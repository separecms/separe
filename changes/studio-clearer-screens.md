Summary:
- Clearer screens in the Studio: the rules of an automation in even columns with a list of values to click, the notification rules, the Share image tab and the overview of menus.

### Added
- **Automations:** the step window has a list of the values the step can use, by the step they come from. A click puts one into the field you are in; after a test the list shows the values the test had.
- **Automations:** a rule on a value with known choices (an approval's decision, a field with a list) offers them. **If / else** shows the steps that follow when its rules are true and otherwise.
- **Notification rules:** suggested rules for activity that no rule covers yet.

### Changed
- **Automations:** the rules of a condition line up in columns (value, comparison, compared with), with *and* or *or* between them.
- **Notification rules** are a list that says what each rule sends, its filters and pace, where it goes and when it last sent, with a switch on every rule.
- Plugins get three more icons: `Maximize2`, `Download` and `ImageOff`.

### Fixed
- The fields of an automation step have the same height.
- A notification rule with a collecting time that is not in the list showed an empty choice.
