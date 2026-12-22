# Changelog

All notable changes to this module are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

Nothing yet.

## [1.0.2] - 2026-12-22

### Changed

- The module uses module API 2.2 on Node.js 26 and needs Companion 5.1 or newer. Older versions of
  Companion keep version 1.0.1.
- Folder and device details are requested four at a time instead of all in the same moment, which is
  easier on an instance with many folders.

### Added

- The folder state `starting`, which Syncthing reports since version 2.1 while it sets a folder up.
  It used to show as `unknown`.

### Fixed

- An action that Syncthing answers with an error, for example because it names a folder that does
  not exist, no longer marks the whole connection as failed. It is logged as a warning.
- A cleared GUI port now means 8384 for the connection as well. The address shown already said so,
  while the connection went to port 80.
- `gui_url` is a valid address when the host is an IPv6 address.
- Changing the host while a poll was running could briefly show the values of the old instance, and
  the new one only followed at the next poll.
- The pause, override and revert presets of a folder could replace the preset of another folder whose
  id ends in one of those words, such as `music` and `music-pause`.

## [1.0.1] - 2026-10-11

### Changed

- The folder and device fields in feedbacks now accept a typed-in id or an expression, as the ones
  in actions always did. A feedback could otherwise not follow a folder chosen by an expression, or
  one the module had not seen yet.
- The pause, resume and toggle fields no longer offer an expression mode, which made no sense for a
  fixed choice.

### Removed

- The per-folder variable `errors`. It held exactly the same value as `pull_errors`, and its name
  could collide with another folder's: a folder `x` and a folder `x_pull` both produced
  `folder_x_pull_errors`, so one could show the other's count. Use `pull_errors` instead.

### Fixed

- The lint configuration and the module checks workflow follow the module template again, as the
  Bitfocus review requires.
- The upgrade script type includes the module's secrets, so a future upgrade that touches the API
  key is type-checked.

## [1.0.0] - 2026-10-02

First release.

### Connection and setup

- Connects to the REST API of a single Syncthing instance over HTTP or HTTPS, with an option to
  accept the self-signed certificate Syncthing generates for its own web interface.
- Finds Syncthing instances on the local network by listening for the announcements they
  broadcast, checks that their web interface actually answers, and offers them for selection with
  their machine name and short device ID. Any other address can be typed in.
- Can read the API key from an instance whose web interface has no password, and stores it as a
  Companion secret. A protected instance is reported in the log, and the key is then entered by
  hand.
- A new connection contacts nothing until a host has been chosen.

### Staying up to date

- Follows the Syncthing event stream, so folder state, transfer progress, pause and resume, and
  devices coming and going reach buttons within milliseconds.
- Polls underneath as a safety net, so a missed event cannot leave the state wrong, and reads the
  expensive folder status only rarely while events are flowing.
- Recovers from a broken connection and from a restarted Syncthing by itself.
- Follows changes to the instance's folders and devices without reloading the connection.

### Actions

- Rescan all folders, or a single folder.
- Pause, resume or toggle a folder or a device, or pause and resume every device at once.
- Override remote changes on a send-only folder, and revert local changes on a receive-only folder.
- Restart Syncthing, shut it down, clear its error list, and refresh the status immediately.

### Feedbacks

- Connected to Syncthing, restart required, and Syncthing reports errors.
- This machine is up to date, and in sync with all other devices, covering both directions.
- Any folder is syncing. Per folder: state, fully in sync, paused, and failed files. Per device:
  connected, paused, and fully in sync.

### Variables

- Instance-wide: connection, version, platform, own device ID and name, the address of the web
  interface, uptime, byte totals, counts of folders and devices, overall completion, sync state,
  errors, a pending restart, and what the network search has found.
- Per folder and per device, each under two names: one derived from the identifier, which survives
  renaming, and one derived from the label or device name, which reads better.

### Presets

- An overview of sync state, connection, devices, transfers and errors.
- One button per folder and per device, generated from the instance's configuration, with pause
  buttons and, where they apply, override and revert.
- Control buttons for rescanning, clearing errors, refreshing, pausing all devices and restarting.
