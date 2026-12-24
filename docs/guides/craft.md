---
updated: 2026-12-24
---

# Craft

Craft is a full screen for building with AI. You say what you want to have. Craft looks at what is there, makes a plan and proposes content types, content and settings. You see every change before it happens.

In the Studio: [Build with Craft](../manual/craft.md).

It is the [AI assistant](ai-assistant.md) with more room. The access, the budget, the AI log, [Ask or Do it](ai-assistant.md#ask-or-do-it) and the rules for changes are the same.

**On this page**

- [Turn it on](#turn-it-on)
- [Open Craft](#open-craft)
- [The conversation](#the-conversation)
- [The plan and the changes](#the-plan-and-the-changes)
- [Apply all](#apply-all)
- [Speak a message](#speak-a-message)
- [Outside projects](#outside-projects)
- [Keyboard](#keyboard)
- [When it is not there](#when-it-is-not-there)

## Turn it on

Craft is the module `craft`. It is off by default and needs the `ai` module. Turn it on at one of three levels:

- **The server:** Server admin › Modules & plugins.
- **An organization:** the organization's settings.
- **A project:** Settings › Modules & plugins.

Craft works for people who may use the assistant in the project. Set that up first: [Turn it on: governance](ai-assistant.md#turn-it-on-governance). Craft is also an agent of its own in Settings › AI › Agents. A project admin can switch it off there.

## Open Craft

- **In a project:** **Craft** in the sidebar, or press <kbd>⌘K</kbd> (<kbd>Ctrl K</kbd>) and type "Craft".
- **Outside projects:** **Craft** in the top bar.
- **From the assistant's panel:** the **More** menu › **Open in Craft**. The conversation moves to Craft and cannot move back. Text you typed and did not send goes along.

Each conversation has its own address, so you can bookmark it. Only its owner can write in it.

While Craft is open, the assistant's panel is hidden. It comes back when you leave Craft.

## The conversation

An empty conversation shows four starters. They depend on the project: an empty one offers things to build, one with content offers to extend, review and tidy it. A starter fills the message box for you to finish. It sends nothing.

The message box has the same controls as the assistant's: attachments, the persona and **Changes: Ask** or **Do it**.

Leaving the screen stops an answer that still comes. The Studio asks first. What was made until then is kept.

## The plan and the changes

The pane on the right opens when there is something in it. You can resize or close it, and the Studio remembers both in this browser.

- **Plan:** the steps Craft works through, each to do, in progress, done or blocked. Craft keeps it up to date while it works.
- **Changes:** every proposal and every call that waited for you, with its state: waits for you, applied, undone, failed, not applied or expired. A click goes to the card. The arrow opens the document or the type.

## Apply all

When two or more changes of an answer wait, **Apply all** accepts them with one click. It works in the order of the cards and stops at the first one that fails. The rest keeps waiting. Craft continues with one message after all of them.

Some changes always need a click of their own:

- A change that deletes something or takes values away.
- A schema change that is breaking, or that some documents would fail.
- Publishing, scheduling and releases.
- Every change after the conversation read text from outside Separe.
- A change that a policy or a boundary holds back.

## Speak a message

The microphone in the message box records a message and turns it into text. It is in Craft and in the assistant's panel. The words go into the message box at the caret. Nothing is sent by itself.

A recording has at most 5 minutes and stops by itself then. Separe does not store it. If turning it into text fails, **Send it again** uses the same recording.

What turns speech into text:

1. **The server's transcription model**, when it has one: Server admin › AI › Use for › Transcription.
2. **The browser's own speech recognition**, in browsers that have one. The Studio says first that the maker of the browser may process what you say. The notice shows once per browser.
3. **Neither:** the button is crossed out. A click on it says why.

Browsers give the microphone only to pages on `https` or on `localhost`. The Studio needs no setting for that.

## Outside projects

Craft in the top bar of the project list, the organization screens and Server admin works on the server, your organizations and new projects. The module has to be on for the server.

After it created a project, the answer has the button **Continue in** with the project's name. It opens Craft in that project with your first message as a draft.

## Keyboard

- <kbd>Enter</kbd> sends, <kbd>Shift Enter</kbd> starts a new line.
- <kbd>Esc</kbd> cancels a recording. Without one it stops the answer.
- <kbd>⌘J</kbd> (<kbd>Ctrl J</kbd>) goes to the message box.

## When it is not there

- **Craft is off:** the address shows which module to turn on. Its conversations are kept and come back with it.
- **Craft is paused:** the AI budget is spent or no model is set up. The conversations stay readable, and a note says who can change it.
- **This conversation is not here:** it was deleted, or it belongs to someone else.
