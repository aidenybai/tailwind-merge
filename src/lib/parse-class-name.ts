import { AnyConfig, ParsedClassName } from './types'

export const IMPORTANT_MODIFIER = '!'

const MODIFIER_SEPARATOR = ':'
const EMPTY_MODIFIERS: string[] = []

// Character codes for the parse loop. Comparing charCodeAt(index) avoids allocating a
// single-character string per character, which adds up on cache-missed tokens.
const CHAR_MODIFIER_SEPARATOR = 58 // ':'
const CHAR_POSTFIX_SEPARATOR = 47 // '/'
const CHAR_OPEN_BRACKET = 91 // '['
const CHAR_CLOSE_BRACKET = 93 // ']'
const CHAR_OPEN_PAREN = 40 // '('
const CHAR_CLOSE_PAREN = 41 // ')'
const CHAR_IMPORTANT = 33 // '!'

// Pre-allocated result object shape for consistency
const createResultObject = (
    modifiers: string[],
    hasImportantModifier: boolean,
    baseClassName: string,
    maybePostfixModifierPosition?: number,
    isExternal?: boolean,
): ParsedClassName => ({
    modifiers,
    hasImportantModifier,
    baseClassName,
    maybePostfixModifierPosition,
    isExternal,
})

export const createParseClassName = (config: AnyConfig) => {
    const { prefix, experimentalParseClassName } = config

    /**
     * Parse class name into parts.
     *
     * Inspired by `splitAtTopLevelOnly` used in Tailwind CSS
     * @see https://github.com/tailwindlabs/tailwindcss/blob/v3.2.2/src/util/splitAtTopLevelOnly.js
     */
    let parseClassName = (className: string): ParsedClassName => {
        // Use simple array with push for better performance
        const modifiers: string[] = []

        let bracketDepth = 0
        let parenDepth = 0
        let modifierStart = 0
        let postfixModifierPosition: number | undefined

        const len = className.length
        for (let index = 0; index < len; index++) {
            const charCode = className.charCodeAt(index)

            if (bracketDepth === 0 && parenDepth === 0) {
                if (charCode === CHAR_MODIFIER_SEPARATOR) {
                    modifiers.push(className.slice(modifierStart, index))
                    modifierStart = index + 1
                    continue
                }

                if (charCode === CHAR_POSTFIX_SEPARATOR) {
                    postfixModifierPosition = index
                    continue
                }
            }

            if (charCode === CHAR_OPEN_BRACKET) bracketDepth++
            else if (charCode === CHAR_CLOSE_BRACKET) bracketDepth--
            else if (charCode === CHAR_OPEN_PAREN) parenDepth++
            else if (charCode === CHAR_CLOSE_PAREN) parenDepth--
        }

        const baseClassNameWithImportantModifier =
            modifiers.length === 0 ? className : className.slice(modifierStart)

        // Inline important modifier check
        let baseClassName = baseClassNameWithImportantModifier
        let hasImportantModifier = false

        if (baseClassNameWithImportantModifier.charCodeAt(baseClassName.length - 1) === CHAR_IMPORTANT) {
            baseClassName = baseClassNameWithImportantModifier.slice(0, -1)
            hasImportantModifier = true
        } else if (
            /**
             * In Tailwind CSS v3 the important modifier was at the start of the base class name. This is still supported for legacy reasons.
             * @see https://github.com/dcastil/tailwind-merge/issues/513#issuecomment-2614029864
             */
            baseClassNameWithImportantModifier.charCodeAt(0) === CHAR_IMPORTANT
        ) {
            baseClassName = baseClassNameWithImportantModifier.slice(1)
            hasImportantModifier = true
        }

        const maybePostfixModifierPosition =
            postfixModifierPosition && postfixModifierPosition > modifierStart
                ? postfixModifierPosition - modifierStart
                : undefined

        return createResultObject(
            modifiers,
            hasImportantModifier,
            baseClassName,
            maybePostfixModifierPosition,
        )
    }

    if (prefix) {
        const fullPrefix = prefix + MODIFIER_SEPARATOR
        const parseClassNameOriginal = parseClassName
        parseClassName = (className: string) =>
            className.startsWith(fullPrefix)
                ? parseClassNameOriginal(className.slice(fullPrefix.length))
                : createResultObject(EMPTY_MODIFIERS, false, className, undefined, true)
    }

    if (experimentalParseClassName) {
        const parseClassNameOriginal = parseClassName
        parseClassName = (className: string) =>
            experimentalParseClassName({ className, parseClassName: parseClassNameOriginal })
    }

    return parseClassName
}
