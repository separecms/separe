### Fixed
- **The project's AI budget stops images.** Images counted towards the budget, but generating and editing went on after it was used up. They now answer `402 ai_budget_exceeded` before the provider is called, and a dry run says so (`wouldExceedBudget`).
- **A paid image is not lost when it cannot be saved.** When the media library refuses an image an agent generated, the error names the generation that keeps the images for 30 minutes.
- Images waiting to be picked take at most 256 MB of the server's memory; the oldest go first.
