# 🦊 Team Manager eSport

*[Version française](README.md)*

**Team Manager eSport** ("tme.") is the free app for amateur League of Legends teams. Players, captains and coaches get each player's stats, the week's champion pools, a schedule, chat and voice, draft preparation, coaching notes, practice mini-games and an optional in-game overlay.

- Website and download: **https://toka120.github.io/fire-team-lol/en/**
- [Terms of Service](https://toka120.github.io/fire-team-lol/terms.html) · [Privacy Policy](https://toka120.github.io/fire-team-lol/privacy.html)
- Free, no ads, no account or password. Windows 10 and 11, plus a browser and mobile version. Available in English and French (lessons and guides are still in French for now).

## The apps

| App | What it does | Download |
|---|---|---|
| **Team Manager eSport Launcher** | Installs, updates and launches the three apps | [FIRE-Launcher-Setup.exe](https://github.com/Toka120/fire-team-lol/releases/download/launcher/FIRE-Launcher-Setup.exe) (also on the Microsoft Store) |
| **Team Manager eSport** | The team app | Through the launcher, or [standalone installer](https://github.com/Toka120/fire-team-lol/releases/latest/download/FIRE-LoL-Setup.exe) / [portable version](https://github.com/Toka120/fire-team-lol/releases/latest/download/FIRE-LoL-Portable.exe) |
| **TMe Kiting** | Practice attack-moving, dodging and Flash | Through the launcher |
| **TMe Listen** | Learn to recognize in-game sounds | Through the launcher |
| **Browser and mobile version** | Most of the app, nothing to install | [Browser](https://toka120.github.io/fire-team-lol/app/m/?pc) · [Phone](https://toka120.github.io/fire-team-lol/m/) |

## Getting started

1. Install the launcher, then **Team Manager eSport** from the launcher.
2. On first launch, enter the **code** given by your team's staff (team, substitute, captain or coach code). Without a code, the basic version still works; a Premium key, offered for free by the creator, unlocks more.
3. Stats, notes and new features update every time you open the app, and the apps update themselves.

## Features

- **Stats and progress**: win rate, ranked games day by day, champions, strengths and areas to work on, read from [dpm.lol](https://dpm.lol) (soon from the Riot Games API).
- **Pools**: every week the coach sets the required champions and a number of games; each player keeps their tier list and champion preferences.
- **Schedule**: availability, practice, scrims, coaching bookings.
- **Chat, forum, idea box, voice and screen sharing** between members.
- **Draft**: compositions, matchups and, during champion select, importing the recommended runes.
- **Coaching**: coach notes and messages (optionally drafted by AI with the coach's own key), guides on lanes and key principles, learning paths and quizzes.
- **In-game overlay** (optional, transparent, movable): runes during draft and loading, full build in game with pick and win rates, a table of the players in the game.
- **Clips**, **profile and shop** (cosmetics unlocked with Embers earned by playing, nothing to buy), **mini-games**.

## Riot Games policies

Team Manager eSport follows the [Riot Games developer policies](https://developer.riotgames.com/policies/general):

- no paid features and no gambling; Embers cannot be bought or converted into money;
- Riot IDs (name#tag) everywhere, no MMR or ELO estimates, no de-anonymization of hidden players;
- the overlay reveals no players during champion select and shows no timers (summoner spells, jungle, ultimates) or power-spike alerts; it never reads game memory and modifies no files;
- the League Client API (LCU) is used locally and read-only, except when the player asks (importing a rune page, spectating a teammate);
- champion, item and spell images are loaded from Data Dragon, Riot Games' official service;
- the future Riot Games API key will stay on a relay server and will never be shipped inside the apps.

## Data and security

See the [Privacy Policy](https://toka120.github.io/fire-team-lol/privacy.html). In short: private team content is encrypted with AES-256-GCM using a key derived from the team code; codes are never stored, only their scrypt hashes; the coach's keys stay on their PC, encrypted by Windows; voice goes peer-to-peer and is never recorded.

## Contact

In the app: **Settings › Report a bug**. Online: this repository's [Issues](https://github.com/Toka120/fire-team-lol/issues) tab.

---

*Team Manager eSport isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties. Riot Games, and all associated properties are trademarks or registered trademarks of Riot Games, Inc.*
