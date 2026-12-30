/**
 * The lengths that the API accepts for the texts of a workflow (`definition.py` and
 * `schemas/workflow.py` of the backend). A field ends at its length, because the API refuses the
 * whole draft for one letter too many, and nothing else would be saved either.
 */
export const MAX_LENGTH = {
  description: 500,
  stepName: 80,
  message: 4000,
  subject: 200,
  question: 2000,
  sql: 10_000,
  url: 2000,
  datasetName: 200,
  sheet: 200,
  column: 200,
  calculatedName: 60,
  expression: 1000,
  path: 300,
  tool: 60,
} as const;
