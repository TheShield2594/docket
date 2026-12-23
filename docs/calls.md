# Calls

Calls are held in a channel, a direct message or an event. Whoever can see that can join its call, with
sound, a camera and screen sharing. Nothing is recorded or transcribed.

They need one more server, which carries the sound and pictures. Without it, nothing about calls is
shown. The rest of the platform works the same either way.

## Why LiveKit

| | Licence | What it takes to run | Why or why not |
| --- | --- | --- | --- |
| **LiveKit** | Apache 2.0 (server and browser library) | One program, one settings file | Chosen. Access is a signed key we make for each person and room, so our own rules decide who gets in. We draw the controls ourselves, so they work by keyboard and match the rest. |
| Jitsi Meet | Apache 2.0 | Four services (web, Prosody, Jicofo, Videobridge) | Complete, but its screens come as a page of their own inside ours, with their own names, accounts and keyboard behaviour. |
| Browser to browser | None needed | Nothing for sound and pictures, but still a relay (TURN) for networks that block direct connections | Each person sends a copy to every other person. Fine for two, poor for five. |

## Set it up

1. Get a machine browsers can reach, with a name such as `calls.example.org`. It can be the same one as the
   platform for a small team.
2. Install the server: <https://docs.livekit.io/home/self-hosting/deployment/>.
3. Make a key and secret: `livekit-server generate-keys`.
4. Start it with settings like these:

   ```yaml
   port: 7880
   rtc:
     tcp_port: 7881
     port_range_start: 50000
     port_range_end: 60000
     use_external_ip: true
   turn:
     enabled: true
     domain: turn.example.org
     tls_port: 5349
     cert_file: /etc/livekit/turn.crt
     key_file: /etc/livekit/turn.key
   keys:
     YOUR_KEY: YOUR_SECRET
   ```

5. Put a reverse proxy with a certificate in front of port 7880, so browsers use `wss://`. Browsers allow
   cameras and microphones only on HTTPS pages (and on `localhost`), so the platform needs a certificate too.
6. Give the web app and the worker these settings, and restart both:

   | Setting | Example | |
   | --- | --- | --- |
   | `LIVEKIT_URL` | `http://10.0.0.5:7880` | Where the platform reaches it. A private address is fine. |
   | `LIVEKIT_PUBLIC_URL` | `wss://calls.example.org` | Where browsers reach it. Leave it out if it's the same. |
   | `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | | From step 3. Keep the secret out of the repository. |

Keep the worker running. It ends calls that are empty, and puts out people who can no longer see the
conversation.

## Ports

| Port | For | Open to |
| --- | --- | --- |
| 443 TCP | The proxy in front of 7880, which sets calls up | Everyone |
| 7880 TCP | The platform's own requests to the server | The platform only |
| 50000 to 60000 UDP | Sound and pictures | Everyone |
| 7881 TCP | The same, where a network blocks UDP | Everyone |
| 5349 TCP | The relay (TURN), for networks that allow only what looks like a web page. Use 443 on an address of its own to get through the strictest. | Everyone |

## Bandwidth

These are estimates from the library's usual settings, not measurements.

- Each person sends about 2 Mbps with their camera on, 2.5 Mbps more when sharing a screen, and under
  0.1 Mbps with sound only.
- Each person receives up to about 1.7 Mbps for every camera they have large on screen, and much less for
  small ones. Pictures nobody is looking at aren't sent.
- The server passes on everything everyone receives. Five people with cameras on is at most about 10 Mbps in
  and 35 Mbps out; usually much less.
- It doesn't decode video, so bandwidth runs out before processor time does.

## Who can get in

- The platform checks, each time someone joins, that they can see the channel or event. It then gives their
  browser a key for that one room, under their own name, that works for two minutes.
- Leaving a channel takes you out of its call straight away. Anything else that ends someone's access is
  noticed by the worker within about ten seconds.
- Guests from outside the workspace can't join: they have no account to check.
- Browsers are told that only pages under `/call` may use a camera, microphone or screen. Everywhere else,
  including the forms the public fills in, they're blocked.
- Sound and pictures are encrypted between each person and the server, but not from the server itself.
  Whoever runs it could listen in.
