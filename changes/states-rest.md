Summary:
- Studio: a quiet offline bar across the Studio; it refreshes the screen when the connection is back.
- Studio: failed saves, checks and runs show one compact note with the server's message, the code, the hint and Details with Copy.
- Studio: plugin crashes, plugin load errors and unknown sections of Settings, Server admin and organization settings use the shared state screens.

### Changed

- **Offline bar.** When the browser goes offline, a bar at the top of the content area says "You are offline. Changes wait until the connection is back." It is announced as a status. The bar also shows "Cannot reach the server" when requests get no answer while the browser is online. Lists and placeholders say that they are waiting. When the connection is back, the bar goes away and the screen's data is fetched again.
- **Failed actions.** About 90 places that drew their own red box or red line for a failed save, check or run now show the shared `ActionError`. It has the server's message, the error code in grey, the hint, Details with Copy details, and Try again where it fits. Red is only on the icon. Offline and an unreachable server read in plain words, never "Failed to fetch". `ActionError` is exported from `@/components/app/common` for screens and plugins. A guard test keeps new code on it.
- **Plugins.** A crashing plugin component shows the shared compact state: "The “…” plugin stopped working", where it crashed, Try again, and Details for the plugin's author. Plugins that failed to load are listed in a quiet card, each with its code, message, hint and Details.
- **Unknown sections.** An unknown section of Settings, Server admin, organization settings or an organization in Server admin shows "Page not found" inside that page, with the way back to it.
- **Setup.** The setup wizard loads with the shared loading state (the faded mark and "Loading").
