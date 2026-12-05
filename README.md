# PV1 — SkillLink Web Project

Editable HTML, CSS, and JavaScript recreation of the SkillLink app bundled inside PV1. The interface and its matching vanilla JavaScript were recovered from the installed app bundle; they are not the missing original authoring source. The local API and SQLite seed database are included so the app’s account, feed, repository, profile, and messaging features can run.

## Open in VS Code

1. Open VS Code.
2. Choose **File → Open Folder…** and select this `PV1-Web-Project` folder.
3. Open `index.html`, `style.css`, or `script.js` to edit the web project.

## Run locally

Install Node.js 22.5 or newer. In VS Code, open **Terminal → New Terminal** and run:

```sh
npm install
npm start
```

Then open <http://localhost:3001> in a browser. The local database is created in a `data/` folder the first time the server starts. Demo sign-in: username `aarav_sharma`, password `nexhub123`. You can also create an account.

The app uses Google Fonts when online. The Courses links open their providers’ websites. Skill AI provides its included local planning response; external model and live research connections were not present in the app bundle.

## Project files

- `index.html` — app shell and page metadata
- `style.css` — responsive dark theme and component styles
- `script.js` — interface, navigation, and browser interactions
- `server/` — local API, authentication, and SQLite demo data
