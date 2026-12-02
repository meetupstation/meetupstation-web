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
> check the [ICE configuration](#ice-configuration) section if you are behind CGNAT.  

## NGINX configuration

This is a static web site, NGINX needs only the `root` directive inside the server block.  

```nginx
    root /var/www/meetupstation-web;
```
Without signalling this is incomplete, though. Refer to [meetupstation-api](https://github.com/meetupstation/meetupstation-api/) for more details.  

## What's up with the unconventional UI?

The settings icon brings it up as a JSON object. Edit it, close, the URL is updated to reflect the modification. Bookmark, or send to a friend.  

The default settings specify the `signalServer` as empty string, it means the same host where the front-end is. It can be customized as `"signalServer": "https://meetupstation.com"`.  

The `rooms` field is updated automatically following the UI actions. Thus sending the full URL to a friend, results to them joining the call automatically.  

## ICE configuration

By default, there is no STUN or TURN server specified for the WebRTC connection. This configuration works only when peers are part of the same LAN.  

In case one of the peers has a publicly accessible IP address, then a successful connection can be established given a STUN server such as below:  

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

Eventually, as most of the internet is running behind Consumer-grade NAT, a TURN configuration is necessary for successful connection. But `meetupstation` does not have a publicly available TURN server. Although, a successful [login](https://meetupstation.com/v1/api/login) will reveal one.  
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

The host accepts connections from as many guest peers as there are, but when `echoStreamsCount` is 0, only the host track is sent to every participant.  
Set `"echoStreamsCount": 4` to have first 4 guests available to every call participant. Basically this sets up a room for 5 participants, the host included.  

This is a SFU functionality built inside the host browser tab.  

Alternatively, every participant can also host as many rooms in the same browser tab. With uncomfortable human labor and communication, a mesh configuration can be achieved.  

## End to end encryption

By default it is turned off, for now. Unless the UI is improved, open the settings, edit to something like `"e2eKey": "a"`. Upon closing the settings editor, a proper, random key will be generated and be stored as part of the URL.  
Send the meeting URL to other participants over your favourite end to end encrypted chat application and enjoy.  

> [!IMPORTANT]
> Do not expose the call URL in public areas.  