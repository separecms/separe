Summary:
- A retried automation run marks the steps it kept from the failed run, links back to it, and keeps the decision of an `if` or `switch` around the step it retries from.
- Templates pick their document type from the fields it has, then the documents, and ask when nothing tells the types apart.

### Changed
- **Retry from a step** (TES-845) keeps only the steps that ran before that step in the failed run. The new run has `retryOf: { runId, stepId }`, and the kept steps have `kept: true`. A step inside an `if` or `switch` branch keeps the branch's decision. The run page shows **Kept** on those steps and links the run it retried.
- **Template defaults** (TES-845). The `type` parameter of an automation template defaults to a type with the field the template needs, then a type the template suggests, then the type with the most documents. When nothing tells the types apart, the template asks, and the error's hint lists the options.

### Added
- **Demo:** *Take a page offline* has a run retried from its failing step, and *Publish when the translation arrives* waits for a hook that reported another page.
