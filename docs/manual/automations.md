---
updated: 2026-12-24
---

# Automate a routine task

Let the Studio do small jobs by itself, for example tell the team when a big order arrives.

Only developers, admins and owners can make automations. Editors can run the ones that have a button.

An automation has two parts: what starts it, and the steps it does. You find them under **More**, then **Automations**. No such tool there? Automations are switched off. Ask the person who runs your server.

## Start from a template

The quickest way.

1. Click **From a template** and choose one, for example "Tell the team when something is published".
2. Fill in its fields: which posts, which people.
3. Look at the preview. It shows what each step would do. Nothing is saved or sent.
4. Click **Create draft**. The automation opens, still switched off.

## Make your own

This example tells the editors about big quote requests.

1. Click **New automation** and write a **Name**.
2. Under **What starts it**, choose **A form is submitted**. Click **Create**.
3. Click the first box. Choose the **Form**.
4. Under **Only start when…**, click **Add a rule**. A rule reads from left to right: choose **Budget**, how to compare, and the value. Click **Done**.
5. Click **Add step** and choose **Notify people in the Studio**.
6. Choose who gets it. Write the **Title**. To put in the name of the company, click **Company** in the list on the right side.
7. Click **Done**, then **Save**.

Need two different ways? Add the step **If / else**. It checks a rule and has one path when it is true and one for the rest. The window shows the steps of both.

A number at the top, such as "1 problem", means something is missing. Click it to go there.

## Try it, then switch it on

1. Click **Test**.
2. Choose a **Document** or a **Submission** to try it with.
3. Click **Run the test**. You see what each step would do. Nothing is changed and nobody gets a message, unless you tick a step under **Do it for real**.
4. Close the test. Switch the automation **On** at the top.

When you change it later, the old version keeps running. Save, then click **Turn on the changes**.

## See what it did

Open the automation and click **Runs**. Each line is one time that it ran. Click a line to see every step.

Did a run fail? The red step says why. Correct the cause, then click **Retry the run**.

To hear about it next time, open **Settings** in the automation and switch on **Alerts**.

## Run one by hand

Some automations wait for a button.

1. Open the post and click **⋯** at the top.
2. Choose **Run** with the name of the automation.
3. Fill in what it asks and start it. You see how it goes.

## Common questions

**It says "Approval pending".** This automation can do something risky, so an admin must allow it first.

**It waits and does nothing.** Perhaps it asks a person to approve. The task is in the [Inbox](inbox.md) of that person, under **Needs you**.

**How do I stop it?** Switch it **Off**. A step that is running right now finishes. Everything that waits is cancelled.

**Can an AI agent make one for me?** Yes. Ask it in your own words, test the result, and switch it on yourself.

For developers and admins: [Automations](../guides/automations.md), [Automations in the Studio](../guides/automations/studio.md).
