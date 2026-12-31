# Counting how far people get

A form's Insights page shows how many people opened it, answered something, reached each page and sent it, which
question they were at when they left, and how long it takes. It's on for every form. Turn it off in the form's
settings, under Keeping data.

What is kept is one table of counts, `docket_form_stats`: the form, its version, the day, what was counted
(such as "reached this page") and how many. There is no list of visits. No answer, address, browser or cookie is
stored, and nothing is sent anywhere else. As when a form is sent, the visitor's address makes a scrambled key
for a limit on how often one connection can be counted, which is forgotten within hours.

The browser tab remembers what has been counted, so a reload isn't a second visit. That's gone when the tab
closes. Coming back with a "finish later" link goes on with the first visit.

Browsers that send `Sec-GPC: 1` (Global Privacy Control) or `DNT: 1` aren't counted, nor are people whose
browser runs no scripts. So the numbers show where a form is hard work, and aren't a record of
how many responses there were.
