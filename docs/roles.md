# Who can do what with forms

Everyone in a workspace has a role, set under Settings, People. Forms, and the responses to them, belong to the
workspace, never to whoever made them, so nothing is lost when someone leaves.

| | Viewer | Editor | Admin |
|---|:-:|:-:|:-:|
| See forms, responses, their files and their history | ✓ | ✓ | ✓ |
| See insights, and reusable blocks | ✓ | ✓ | ✓ |
| Download a form's definition | ✓ | ✓ | ✓ |
| Make, change, publish and close forms | | ✓ | ✓ |
| Make, change and delete reusable blocks | | ✓ | ✓ |
| Assign responses, move them on, decide, close and add notes | | ✓ | ✓ |
| Make a new link for the next person to fill in their part | | ✓ | ✓ |
| Download responses as CSV or JSON | | ✓ | ✓ |
| Set up webhooks, pre-filled links and emails about new responses | | ✓ | ✓ |
| Delete forms and responses | | | ✓ |
| Remove personal details from a response | | | ✓ |
| Be told about plan limits | | | ✓ |

The server checks the role each time, whatever the page shows. People filling in a form need no account, and
reach only the published form and what a private link of their own leads to.

## When someone leaves

Remove them under Settings, People. Their sessions end within seconds, and nothing can be assigned to them any
more. What was assigned to them stays so until someone changes it, and their name still shows on what they did.
Only their name is kept for that, in `people.former.json` beside the list of people. Anyone removed
before that file existed shows as "Former member", unless their name is added to it.

## For developers

- `packages/docket/test/roles.test.ts` tries each service with every role. Something new that takes a session has
  to be added there.
- `apps/web/test/guards.test.ts` lists every page, route and server action, and fails if one doesn't ask who's
  signed in and isn't on its list of what's open to anyone.
- The development sign-in, where you pick a seeded person, refuses to run in production. `PLATFORM_DEV_AUTH=allow`
  is only for trying a production build on your own machine, and Docker turns it off.
