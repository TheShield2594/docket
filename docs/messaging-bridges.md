# Messaging bridges: an evaluation

Should a channel here be bridged to WhatsApp, Matrix or similar, so people outside can take part
from the app they already use? This looks at whether that fits a self-hosted, privacy-first
platform. Nothing here is built. It was written from general knowledge of these systems, without
trying one, so check the details again before building on it.

**In short: not now.** Guests cover the need without a copy of the conversation leaving the
server. If a bridge is wanted later, Matrix on a homeserver you run yourself is the one that fits.

| | Matrix, own homeserver | Matrix, someone else's | WhatsApp, official API | WhatsApp, unofficial bridge | Guests (built) |
|---|---|---|---|---|---|
| Runs on your own server | Yes | No | No, goes through Meta | Partly | Yes |
| Messages copied elsewhere | To the servers of whoever joins the room | Yes | To Meta | To WhatsApp's servers | No |
| Can take back access | New messages only; other servers keep theirs | New messages only | New messages only | New messages only | At once, all of it |
| Allowed by the provider | Yes | Yes | Yes, with a business account | No: accounts can be banned | |
| Extra to run | A homeserver and a bridge | A bridge | A public webhook and a Meta app | A bridge and a phone account | Nothing |

**Matrix.** It's open and made for bridging: an "application service" can speak for our people in
a room, and pass on what others say. But a room is copied to the server of everyone in it, so
deleting a message or ending someone's access can't be made to work the way it does here. End-to-end
encrypted rooms would need the bridge to hold keys, which ends the encryption at the bridge.

**WhatsApp.** The official business API sends every message through Meta, limits what can be sent
to someone who hasn't written lately to approved templates, and is made for customer service more
than for group conversations. Unofficial bridges act as someone's own phone. That breaks
WhatsApp's terms, and the account can be closed.

**If one is built,** it should:

- be off unless whoever runs the server sets it up, and then be turned on for one channel at a time
- show in the channel that it's copied elsewhere, as it's shown now that guests can read it
- treat people on the other side as guests: their words are plain text, and can't mention or link
- send names of people only, and leave out what's linked, as guests' pages do
