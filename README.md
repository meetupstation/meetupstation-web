## Set up the web application

```bash
git clone https://github.com/meetupstation/meetupstation-web
cd meetupstation-web
npm install
npx tsc
```

Optionally, run ESLint to keep the code clean:  

```bash
npx eslint --fix
```

## What does it do?

1. Click the phone icon to start a call.  
2. Set up your camera/microphone.  
3. Send the URL to a friend and start talking.  

> [!NOTE]
> Check the [ICE configuration](#ice-configuration) section if you are behind CGNAT.  

## NGINX configuration

This is a static web site, NGINX needs only the `root` directive inside the server block.  

```nginx
    root /var/www/meetupstation-web;
```
Without signaling this is incomplete, though. Refer to [meetupstation-api](https://github.com/meetupstation/meetupstation-api/) for more details.  

## What's up with the unconventional UI?

The settings icon shows the JSON editor. Edit it, close it, and the URL is updated to reflect the changes. Bookmark it or send to a friend.  

The default settings specify the `signalServer` as an empty string, which means the same host as the front end. It can be customized, e.g. `"signalServer": "https://meetupstation.com"`.  

The `rooms` field is updated automatically following the UI actions. Thus sending the full URL to a friend, results in them joining the call automatically.  

## ICE configuration

By default, there is no STUN or TURN server specified for the WebRTC connection. This configuration works only when peers are on the same LAN.  

If one of the peers has a publicly accessible IP address, then a successful connection can be established given a STUN server such as below:  

```json
{
  "rooms": {},
  "rtcConfiguration": {
    "iceServers": [
      {
        "urls": [
          "stun:stun.l.google.com:19302"
        ]
      }
    ],
    "iceTransportPolicy": "all"
  },
  "echoStreamsCount": 0,
  "e2eKey": "",
  "signalServer": ""
}
```

In practice, as most of the internet is running behind consumer-grade NAT, so a TURN configuration is necessary for successful connection. `meetupstation` does not have a publicly available TURN server, but a successful [login](https://meetupstation.com/v1/api/login) will reveal one.  
Below is an example of a TURN configuration:  

```json
{
  "rooms": {},
  "rtcConfiguration": {
    "iceServers": [
      {
        "urls": [
          "turns:example.com:3478?transport=udp",
          "turns:example.com:3478?transport=tcp"
        ],
        "username": "1796229349:user",
        "credential": "0zWwZyJg+F6Ztc"
      }
    ],
    "iceTransportPolicy": "relay"
  },
  "echoStreamsCount": 0,
  "e2eKey": "",
  "signalServer": ""
}
```

## SFU

The host accepts connections from as many guest peers as they join, but when `echoStreamsCount` is 0, only the host track is sent to every participant.  
Set `"echoStreamsCount": 4` to make the first 4 guests available to every call participant. This sets up a room for 5 participants, the host included.  

This is `SFU` functionality built inside the host browser tab.  

Alternatively, every participant can host as many rooms in the same browser tab. With some tedious manual coordination, a mesh configuration can be achieved.  

## End-to-end encryption

By default it is on. To regenerate the key, refresh, or open the settings, edit to something like `"e2eKey": "a"`. Upon closing the settings editor, a random key will be generated and stored as part of the URL.  
To turn off, edit to `"e2eKey": ""`.  
Send the meeting URL to other participants over your favorite end to end encrypted chat application and enjoy.  

> [!IMPORTANT]
> Do not expose the call URL in public areas.  

## Unconventional UI. Some more

Turn off the camera, then turn it on again switches to the next available camera on the device.  

When the host creates a room, it receives an ephemeral key from the signaling server, becoming the owner of the room. This prevents guests from accidentally acting as the host.  
The ephemeral key is not part of the settings and is not stored permanently, so a page refresh will lose it, and the host will lose control of the room.  
The signaling server has a 2-minute timeout before it removes the room from memory, making the room available again.  