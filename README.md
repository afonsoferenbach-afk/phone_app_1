# Parley

A chat website that looks and works like WhatsApp, but your contacts are AI models: Claude, OpenAI, Gemini, many other services, and models that run on your own computer.

Parley runs on one computer (Windows, Mac or Linux). You open it there, and on your iPhone, iPad and other computers in the same Wi-Fi.

## 1. Download it

[Download this ZIP file](https://github.com/afonsoferenbach-afk/phone_app_1/archive/refs/heads/claude/festive-newton-7y2hfa.zip) and unpack it. On Windows: right-click the file, then **Extract All**.

(The app is on the branch `claude/festive-newton-7y2hfa`. If you download it from GitHub's main page instead, choose that branch first.)

## 2. Install Node

Node is the free program that runs Parley. Download the **LTS** version from [nodejs.org](https://nodejs.org) and install it with the suggested settings. Parley needs version 22.13 or newer.

## 3. Start it

Open a command window in the unpacked folder, the one that contains the file `package.json`:

- **Windows:** open the folder, click into the address bar at the top, type `cmd` and press Enter.
- **Mac:** open Terminal, type `cd` and a space, drag the folder into the window and press Enter.

Then type these two lines, one after the other:

```
npm install
npm start
```

When it says that Parley is running, open <http://localhost:4242> in your browser and choose a password.

- If Windows asks about the firewall, allow private networks. Otherwise your phone can't reach Parley.
- Leave the command window open. Closing it stops Parley.
- Next time, `npm start` is enough.

## 4. Connect an AI service

Choose **Connect your first AI**, or later **AI services**, and pick a service. Then tap a model to start chatting.

- **Claude:** sign in once on this computer and leave the key field empty, or paste an API key.
  ```
  ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
  ```
- **OpenAI, Gemini and other online services:** paste an API key. The app has a link to the page where you get one.
- **On your own computer, for free:** install [Ollama](https://ollama.com) or [LM Studio](https://lmstudio.ai), start it, and pick it in the list.

Online services charge for what you use. Subscriptions such as ChatGPT Plus or Claude Pro usually don't cover this.

## 5. Open it on your other devices

Parley has to be running, and the device has to be in the same Wi-Fi. The command window shows the address to use. It looks like `http://192.168.1.20:4242`.

- **iPhone and iPad:** open the address in Safari and enter your password. To use it like an app, tap the Share button, then **Add to Home Screen**. Sign in once more in the new app.
- **Windows:** open the address in Edge or Chrome and enter your password. On the computer that runs Parley, use <http://localhost:4242>.

You can also skip typing: **Settings → Linked devices** shows a code that you scan with the camera.

## Good to know

- Your chats and keys are in the folder `data`. Copy it to make a backup, and don't share it with anyone.
- Forgot the password? Stop Parley and type `npm run reset-password`.
- Parley is made for your home network. Don't open it to the internet without HTTPS.
