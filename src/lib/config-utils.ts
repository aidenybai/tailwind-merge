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
 * `mergeClassList` previously redid this work for every token on every cache-missed string.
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

    return {
        cache: createLruCache<string, string>(config.cacheSize),
        parseClassName,
        sortModifiers,
        postfixLookupClassGroupIds,
        getClassGroupId,
        getConflictingClassGroupIds,
        getClassDescriptor,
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
