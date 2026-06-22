import { createClassGroupUtils } from './class-group-utils'
import { createLruCache } from './lru-cache'
import { createParseClassName, IMPORTANT_MODIFIER } from './parse-class-name'
import { createSortModifiers } from './sort-modifiers'
import { AnyClassGroupIds, AnyConfig } from './types'

export type ConfigUtils = ReturnType<typeof createConfigUtils>

/**
 * Precomputed analysis of a single class name, memoized per token in `descriptorCache`.
 *
 * Parsing, class-group lookup and conflict-group lookup are deterministic for a given config, so a
 * token only needs to be analyzed once and can be reused across every class string that contains it.
 *
 * `classId` and `conflictKeys` use the same string format as the previous inline implementation, so
 * the conflict-tracking semantics are unchanged.
 */
export interface ClassDescriptor {
    /** True for prefix-mismatched or non-Tailwind tokens, which are kept verbatim and never tracked. */
    isExternal: boolean
    /** Conflict key for this class: `{importantModifier}{variantModifiers}{classGroupId}`. */
    classId: string
    /** Conflict keys this class overrides: `{importantModifier}{variantModifiers}{conflictGroupId}`. */
    conflictKeys: string[]
}

// Shared for every external/non-Tailwind token: the merge loop only reads `isExternal` for these.
const EXTERNAL_DESCRIPTOR: ClassDescriptor = { isExternal: true, classId: '', conflictKeys: [] }

export const createConfigUtils = (config: AnyConfig) => {
    const parseClassName = createParseClassName(config)
    const sortModifiers = createSortModifiers(config)
    const postfixLookupClassGroupIds = createPostfixLookupClassGroupIds(config)
    const { getClassGroupId, getConflictingClassGroupIds } = createClassGroupUtils(config)

    // Bounded the same way as the whole-string cache, so dynamic arbitrary values (`w-[123px]`)
    // cannot grow it without limit.
    const descriptorCache = createLruCache<string, ClassDescriptor>(config.cacheSize)

    const computeClassDescriptor = (originalClassName: string): ClassDescriptor => {
        const { isExternal, modifiers, hasImportantModifier, baseClassName, maybePostfixModifierPosition } =
            parseClassName(originalClassName)

        if (isExternal) {
            return EXTERNAL_DESCRIPTOR
        }

        let hasPostfixModifier = !!maybePostfixModifierPosition
        let classGroupId: ReturnType<typeof getClassGroupId>

        if (hasPostfixModifier) {
            const baseClassNameWithoutPostfix = baseClassName.substring(
                0,
                maybePostfixModifierPosition,
            )
            classGroupId = getClassGroupId(baseClassNameWithoutPostfix)

            const classGroupIdWithPostfix =
                classGroupId && postfixLookupClassGroupIds[classGroupId]
                    ? getClassGroupId(baseClassName)
                    : undefined
            if (classGroupIdWithPostfix && classGroupIdWithPostfix !== classGroupId) {
                classGroupId = classGroupIdWithPostfix
                hasPostfixModifier = false
            }
        } else {
            classGroupId = getClassGroupId(baseClassName)
        }

        if (!classGroupId) {
            if (!hasPostfixModifier) {
                return EXTERNAL_DESCRIPTOR
            }

            classGroupId = getClassGroupId(baseClassName)

            if (!classGroupId) {
                return EXTERNAL_DESCRIPTOR
            }

            hasPostfixModifier = false
        }

        // Skip sorting for empty or single modifier
        const variantModifier =
            modifiers.length === 0
                ? ''
                : modifiers.length === 1
                  ? modifiers[0]!
                  : sortModifiers(modifiers).join(':')

        const modifierId = hasImportantModifier
            ? variantModifier + IMPORTANT_MODIFIER
            : variantModifier

        const conflictGroups = getConflictingClassGroupIds(classGroupId, hasPostfixModifier)
        const conflictKeys: string[] = []
        for (let i = 0; i < conflictGroups.length; ++i) {
            conflictKeys.push(modifierId + conflictGroups[i]!)
        }

        return {
            isExternal: false,
            classId: modifierId + classGroupId,
            conflictKeys,
        }
    }

    const getClassDescriptor = (originalClassName: string): ClassDescriptor => {
        const cached = descriptorCache.get(originalClassName)
        if (cached !== undefined) {
            return cached
        }

        const descriptor = computeClassDescriptor(originalClassName)
        descriptorCache.set(originalClassName, descriptor)
        return descriptor
    }

    // Reused "keep this token" buffer, indexed by token position, so the merge avoids allocating a
    // per-call array. Grown on demand for unusually long class lists; every slot up to the token
    // count is overwritten each call, so no reset is needed.
    let keepFlags = new Uint8Array(64)

    // Set by `splitClassList` when a separator run contains whitespace other than a plain space
    // (tab/LF/etc). The no-op shortcut can only return the raw input when every separator is a
    // single space, since the rebuild always joins with a space.
    let splitSawNonSpaceWhitespace = false

    // Splits on runs of ASCII whitespace (space, tab, LF, VT, FF, CR), skipping leading and trailing
    // runs so no separate `trim()` allocation is needed.
    //
    // NOTE: this is narrower than the previous `/\s+/`, which also split on Unicode whitespace such
    // as the non-breaking space. Tailwind class tokens are ASCII, so this matches realistic input,
    // but it is a behavior change for class strings separated by non-ASCII whitespace.
    const splitClassList = (classList: string): string[] => {
        const tokens: string[] = []
        const length = classList.length
        let tokenStart = -1
        splitSawNonSpaceWhitespace = false

        for (let index = 0; index < length; index++) {
            const charCode = classList.charCodeAt(index)

            if (charCode === 32) {
                if (tokenStart !== -1) {
                    tokens.push(classList.slice(tokenStart, index))
                    tokenStart = -1
                }
            } else if (charCode >= 9 && charCode <= 13) {
                splitSawNonSpaceWhitespace = true
                if (tokenStart !== -1) {
                    tokens.push(classList.slice(tokenStart, index))
                    tokenStart = -1
                }
            } else if (tokenStart === -1) {
                tokenStart = index
            }
        }

        if (tokenStart !== -1) {
            tokens.push(classList.slice(tokenStart))
        }

        return tokens
    }

    const mergeClassList = (classList: string): string => {
        const classNames = splitClassList(classList)
        const classCount = classNames.length

        // A single class can never conflict with itself, so it is always kept verbatim. Empty input
        // splits to zero tokens and falls through: the loops below no-op and the rebuild returns ''.
        if (classCount === 1) {
            return classNames[0]!
        }

        if (classCount > keepFlags.length) {
            let capacity = keepFlags.length
            while (capacity < classCount) capacity *= 2
            keepFlags = new Uint8Array(capacity)
        }

        /**
         * Set of classGroupIds in following format:
         * `{importantModifier}{variantModifiers}{classGroupId}`
         */
        const classGroupsInConflict: string[] = []

        // Pass 1, right to left: the rightmost class per group wins, so a token is kept unless a
        // later class already claimed one of its conflict keys. `tokenCharCount` sums every token's
        // length so the no-op shortcut can tell whether the input was already normalized.
        let didDrop = false
        let tokenCharCount = 0
        for (let index = classCount - 1; index >= 0; index -= 1) {
            const originalClassName = classNames[index]!
            tokenCharCount += originalClassName.length

            const { isExternal, classId, conflictKeys } = getClassDescriptor(originalClassName)

            if (isExternal) {
                keepFlags[index] = 1
                continue
            }

            if (classGroupsInConflict.indexOf(classId) > -1) {
                keepFlags[index] = 0
                didDrop = true
                continue
            }

            classGroupsInConflict.push(classId)
            for (let i = 0; i < conflictKeys.length; ++i) {
                classGroupsInConflict.push(conflictKeys[i]!)
            }

            keepFlags[index] = 1
        }

        // No-op shortcut: when nothing was dropped and the input is already space-normalized, the
        // rebuild would just recreate `classList`. The length equality holds only when whitespace is
        // exactly `classCount - 1` single-space separators (no leading, trailing, or doubled runs).
        if (
            !didDrop &&
            !splitSawNonSpaceWhitespace &&
            classList.length === tokenCharCount + classCount - 1
        ) {
            return classList
        }

        // Pass 2, left to right: emit kept tokens in source order.
        let result = ''
        for (let index = 0; index < classCount; index++) {
            if (keepFlags[index] === 1) {
                if (result) result += ' '
                result += classNames[index]
            }
        }

        return result
    }

    return {
        cache: createLruCache<string, string>(config.cacheSize),
        parseClassName,
        sortModifiers,
        postfixLookupClassGroupIds,
        getClassGroupId,
        getConflictingClassGroupIds,
        getClassDescriptor,
        mergeClassList,
    }
}

const createPostfixLookupClassGroupIds = (config: AnyConfig) => {
    const lookup: Partial<Record<AnyClassGroupIds, true>> = Object.create(null)
    const classGroupIds = config.postfixLookupClassGroups

    if (classGroupIds) {
        for (let i = 0; i < classGroupIds.length; i++) {
            lookup[classGroupIds[i]!] = true
        }
    }

    return lookup
}
