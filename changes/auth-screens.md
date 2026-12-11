Summary:
- The sign-in pages, the setup wizard and the OAuth consent screen share one calm frame: the logo in a top bar, one card, the main action last.
- The consent screen fits a desktop window: who asks on the left, what it may do on the right as plain-language presets (Read only; Drafts, reviewed by a person; Drafts and publishing; Custom), and Allow access always in view.

### Changed

- **One frame for the sign-in family** (sign-in, the two-factor step, the sign-in link page, forgot and reset password, accept invite, confirm email, the confirmation link page, the setup wizard and the OAuth consent screen): the Separe logo and the theme menu in a quiet top bar, one card centred below, the way back (**Back to sign in**) under it. It works in light and dark, in Classic and Calm. State pages (email sent, done, a link that does not work) carry one icon above the title.
- **OAuth consent screen:**
  - On a desktop, one card in two columns. **Left:** the app (its logo or initial, no robot), the account it acts as, **Verified app** with its host or **Unverified app** as plain information (no yellow banner), **Returns to** with the redirect host, the app's website and the command-line note for `separe login`. **Right:** what it may do and where.
  - The permissions are presets in words: **Read only**, **Drafts, reviewed by a person** (recommended, the default), **Drafts and publishing** (marked once, quietly: *Makes changes live*), and **Custom** with one checkbox per scope, the scope codes second. A preset offers only the scopes the client asked for; the role still limits what is granted.
  - **Where** is one line, such as *All my projects · Every dataset my role can use*, with **Change** for organizations, projects and per-project datasets.
  - **Deny**, **Allow access** and *You can disconnect it any time under Account › Connections* stick to the bottom of the window: in view without scrolling at 1280 × 800, and while Custom or Where is open. The app's column stays in view beside a long right column.
  - What Allow and Deny send is unchanged (checked against the screen's earlier code in `test/consent-presets.test.ts`).
- Risky permissions in the permission lists (the consent screen's Custom and **New agent token**) are marked with a muted word and a warning icon instead of amber text.
- **Sign in:** the tab order is email, password, **Forgot password?**, **Remember me**, **Sign in**. A wrong password keeps the address, empties the password field and puts the cursor in it. Fields and buttons are a little larger. **Check your email** after asking for a sign-in link is a page of its own.
- **Two-factor step:** says which account signs in; the code field has the focus and the one-time-code autofill.
- **Accept invite:** the address is read-only instead of disabled, so password managers save the new password with it.
- The server's own pages (OAuth errors, the answer of `separe login` in the browser) draw the same frame in plain HTML.
