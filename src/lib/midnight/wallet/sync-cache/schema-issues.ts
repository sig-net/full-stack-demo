import type { z } from 'zod'

/**
 * Names each failing path of a zod error and the kind of its failure, and quotes no value the
 * schema was given, so the text is safe in a refusal's detail and a log line.
 *
 * @param error - The failed parse.
 * @param root - How a failure at the empty path is named.
 * @returns Each issue as `path: code`, each path segment cut to 64 characters, joined by `, `.
 */
export function schemaIssuesText(error: z.ZodError, root: string): string {
  return error.issues
    .map(
      (issue) =>
        `${issue.path.map((segment) => cutSegment(String(segment))).join('.') || root}: ${issue.code}`,
    )
    .join(', ')
}

/** How many characters of a path segment, a key read from the parsed text, the text quotes. */
const SCHEMA_ISSUE_SEGMENT_LENGTH = 64

function cutSegment(segment: string): string {
  return segment.length > SCHEMA_ISSUE_SEGMENT_LENGTH
    ? `${segment.slice(0, SCHEMA_ISSUE_SEGMENT_LENGTH)} (cut)`
    : segment
}
