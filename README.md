<p align="center">
  <img src="src/assets/icon.png" width="96" alt="Orbixoom crystal icon">
</p>

<h1 align="center">Orbixoom Launcher</h1>

<p align="center">A Windows launcher for your local Orbixoom Minecraft 1.8.9 client.</p>

<p align="center">
  <a href="https://github.com/Hamdan-tech1/orbixoom-launcher/releases/latest/download/Orbixoom-Setup-1.0.0.exe"><img src="docs/buttons/download.svg" alt="Download Windows installer"></a>
  &nbsp;
  <a href="#getting-started"><img src="docs/buttons/setup.svg" alt="Setup"></a>
  &nbsp;
  <a href="#features"><img src="docs/buttons/features.svg" alt="Features"></a>
  &nbsp;
  <a href="#build"><img src="docs/buttons/build.svg" alt="Build"></a>
</p>

## Features

- Orbixoom themed desktop interface with a 3D skin preview
- Offline profiles and optional Microsoft sign-in
- Local skins and capes, game log, and Java runtime setup
- Windows installer and portable builds

## Getting started

Download the Windows installer above and open Orbixoom Launcher. If your build
does not include a client, choose **Import client JAR** in Launcher settings
and select your own compatible Orbixoom 1.8.9 client. Create an offline profile
or configure your own approved Microsoft application registration for sign-in.
Select Launch to download the required game dependencies.

To run from source, install Node.js 22 or newer and run `npm install` and
`npm start` from this folder.

## Build

Run `npm run dist` to create the Windows installer and portable executable in
`dist`. The client JAR is imported locally after installation.

## Project notes

This project is independent of Mojang and Microsoft. Minecraft and related
assets belong to their respective owners. Account data and application settings
are stored locally. Pixelify Sans is distributed under the SIL Open Font License
in `src/renderer/fonts/OFL-LICENSE.txt`.
