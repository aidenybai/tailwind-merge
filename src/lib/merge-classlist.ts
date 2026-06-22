import { ConfigUtils } from './config-utils'

const SPLIT_CLASSES_REGEX = /\s+/

export const mergeClassList = (classList: string, configUtils: ConfigUtils) => {
    const { getClassDescriptor } = configUtils

    /**
     * Set of classGroupIds in following format:
     * `{importantModifier}{variantModifiers}{classGroupId}`
     * @example 'float'
     * @example 'hover:focus:bg-color'
     * @example 'md:!pr'
     */
    const classGroupsInConflict: string[] = []
    const classNames = classList.trim().split(SPLIT_CLASSES_REGEX)

    // A single class can never conflict with itself, so it is always kept verbatim. This skips
    // parsing, class-group lookup, and conflict tracking for the common case of a one-class string
    // (also reached for empty/whitespace-only input, where the split yields a single empty token).
    if (classNames.length === 1) {
        return classNames[0]!
    }

    let result = ''

    for (let index = classNames.length - 1; index >= 0; index -= 1) {
        const originalClassName = classNames[index]!

        // Per-token analysis is memoized, so a token shared across class strings is parsed once.
        const { isExternal, classId, conflictKeys } = getClassDescriptor(originalClassName)

        if (isExternal) {
            result = originalClassName + (result.length > 0 ? ' ' + result : result)
            continue
        }

        if (classGroupsInConflict.indexOf(classId) > -1) {
            // Tailwind class omitted due to conflict
            continue
        }

        classGroupsInConflict.push(classId)

        for (let i = 0; i < conflictKeys.length; ++i) {
            classGroupsInConflict.push(conflictKeys[i]!)
        }

        // Tailwind class not in conflict
        result = originalClassName + (result.length > 0 ? ' ' + result : result)
    }

    return result
}
