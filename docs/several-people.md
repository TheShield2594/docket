# Several people filling in one response

A form can be filled in by up to ten people, one after another: an applicant, then their employer, then
someone who signs it off. Nobody needs an account. Turn it on in the builder under Settings, Several people.

## Setting it up

- Give each person a name and some sections. A section belongs to exactly one person.
- A question can't use an answer that someone later gives: by then it has been sent. The builder says so.
- Each person can move the response on to a stage when they send their part. It only ever moves forwards.
- "Changing answers" is off for these forms. What someone sent stays as it is, as the next person may have
  gone by it.

## Filling it in

1. The first person opens the form's own link, and sees only their part.
2. Once they send it, the response is in the inbox. They're given a private link for the next person, to copy
   or to have emailed. If they don't pass it on, the team can make a new link on the response's page.
3. The next person fills in theirs, and so on until everyone has.

A link works for as long as "Save and finish later" is set to (30 days unless changed), and saving extends
it. Making a new one stops the old one and keeps what was saved. Links also stop working once the response is
closed, decided or redacted, and while the form is closed. Only a hash of each is stored.

## Who sees what

- Nobody is sent the questions or answers of others, with one exception: earlier answers that someone's own
  questions use, in their logic or wording, go to their browser.
- "They can read all the earlier answers" shows them everything sent before them, to read only.
- What someone has saved but not sent isn't shown to the team, who only see that they've started.
- The server refuses a part with an answer to someone else's question in it.
- The same email address can be used for several people.
- An emailed copy goes to whoever gives that address, and has only their own part in it.

## For other systems

Each response's `participants` lists the people in order, with `role`, `email`, `fieldScope` (their
questions), `invitedAt`, `startedAt` (when they first saved or sent something) and `submittedAt`. It's in the
JSON export and in webhooks, and in a `participants` column in the CSV. `response.submitted` is sent for the
first person, and `response.part_submitted` for each one after.

Insights count the first person only.
