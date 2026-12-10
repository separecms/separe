## Assistant: move, dock and unread replies

Summary:
- Added: **Move and dock the minimized assistant.** Drag its floating button anywhere, or dock it next to Publish in the editor (on other screens, on the Ask button).
- Added: **Unread replies.** A reply that ends while the chat is not on screen shows a number badge until you open the chat.
- Fixed: the minimized assistant no longer covers the editor's Publish button.

### Added

- The minimized assistant's floating button moves by drag (mouse, touch and pen) and by the arrow keys (<kbd>Shift</kbd> for larger steps), with each move announced to screen readers. A double-click on its grip or <kbd>Home</kbd> puts it back. It stays inside the window on resize, and this browser remembers its place.
- A dock button on the floating button: in the editor the assistant becomes a small button in the bottom bar next to **Publish**; on other screens it is the top bar's **Ask** button, with the spinner while it answers. Clicking it opens the chat.
- An unread badge on the floating button, the docked button and the **Ask** button: one for each answer, error, call waiting for **Run** or stopped reply that ends while the chat is not on screen. It pulses once when it changes (not with reduced motion) and clears when the chat opens. The docked state and the count are kept with the panel's state in this browser.

### Fixed

- The floating button no longer covers the editor's bottom bar: its default place is above the bar, measured, and no drag or resize puts it over **Publish**.
