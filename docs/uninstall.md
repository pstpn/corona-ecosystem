# Uninstall Corona

Removing the app from a device leaves your account on the server. Stopping a server disconnects everyone who uses it. The uninstall steps below keep the server data. Erasing it is a separate choice.

## Before you start

- **On a shared device**, sign out while the server is reachable. Keep the server address if you plan to return.
- **If you host a group**, tell the members, stop writes and [back up the server](sharing.md). Verify the backup before deleting anything. A conversation export cannot restore accounts.
- Record any custom `-data` and `-connections` paths. Keep the database, uploads and pairing files together.

## Browser and web app

Choose **Account → Sign out**. Remove the Home Screen shortcut or [uninstall the web app](https://support.google.com/chrome/answer/9658361). To remove cached pages and drafts, clear site data for this server in your browser. This signs you out of other Corona tabs on the same origin.

## iPhone, iPad and Android

Sign out in **Account** first. Save any draft you still need.

- **[iPhone or iPad](https://support.apple.com/en-us/101550)** — touch and hold Corona, choose **Remove App → Delete App**, then confirm.
- **[Android](https://support.google.com/android/answer/13627402)** — open **Settings → Apps → Corona → Uninstall**. Confirm removal.

Files you saved to Downloads or Files remain there. Delete those copies separately if needed.

## Mac app

If this Mac hosts the group, choose **Back up** in the launcher and stop local sharing. Choose **Quit Corona** in the menu bar, then [move Corona.app to the Trash](https://support.apple.com/en-us/102610).

In Finder, choose **Go → Go to Folder** and enter `~/Library/Application Support/Corona`. Keep `Server` for the local database and uploads, and `Connections` for saved hosts. Reinstalling the app can reuse these folders.

For the [cross-platform desktop client](https://github.com/pstpn/corona-ecosystem/blob/main/desktop/readme.md#remove), sign out, quit from the tray and remove the app folder. Preserve the local Server folder before deleting its profile.

## Portable server on Windows, Linux or macOS

Press **Ctrl+C** in the terminal running Corona. The launchers `start.bat` and `start.sh` keep data in `runtime` inside the extracted folder. Move that directory to a private location before removing the extracted package. If you specified `-data`, use that path instead.

## Linux system service

These commands apply to the [packaged systemd service](linux.md). Check the paths first.

```sh
systemctl show corona.service -p FragmentPath -p DropInPaths -p StateDirectory
```

Continue only if the unit is `/etc/systemd/system/corona.service` and the state directory is `corona`. Stop the service and disable startup.

```sh
sudo systemctl disable --now corona.service
```

Keep `/var/lib/corona` for a future restore. If you intend to erase it permanently, follow **Erase server data** below **before** removing the unit.

Remove the unit and reload systemd.

```sh
sudo rm -- /etc/systemd/system/corona.service
sudo systemctl daemon-reload
```

If no other service uses this executable, remove it with `sudo rm -- /usr/local/bin/corona`.

Review `/etc/corona/server.env` and any drop-ins listed above, including `relay.conf`. Keep a private copy if you need to restore the configuration. The installer will stop if it finds an existing data directory.

## Private SSH service

Close the SSH tunnel with **Ctrl+C**. On the host, run these commands as the user who installed the service.

```sh
systemctl --user disable --now corona-ssh.service &&
rm -- "$HOME/.config/systemd/user/corona-ssh.service" &&
systemctl --user daemon-reload &&
rm -- "$HOME/.local/lib/corona-ssh/corona"
```

Your data remains in `~/.local/share/corona-ssh`. Leave lingering enabled if other user services rely on it.

## Docker Compose

Work in the original deployment directory. Keep the project name and environment you used at startup. Replace `docker compose` in every command with the version you used to start the project.

| Deployment | Command prefix |
| --- | --- |
| Bundled Caddy | `docker compose` |
| Existing proxy | `docker compose -f compose.origin.yaml` |
| Bundled Caddy and TURN | `docker compose -f compose.yaml -f compose.relay.yaml` |

Check that this project contains only the services you intend to remove. Record the mount for `/data` before removing containers.

```sh
docker compose ps --all
docker inspect --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Type}} {{.Name}} {{.Source}}{{end}}{{end}}' "$(docker compose ps --all --quiet corona)"
```

For the supplied Compose files, [bring the project down](https://docs.docker.com/reference/cli/docker/compose/down/) without the volumes option.

```sh
docker compose down
```

The named `workspace` volume keeps the group. The bundled proxy also has `certificates` and `configuration` volumes. **Do not add `-v`** if you want to keep any of them.

## Erase server data

**Optional and irreversible.** Verify your backup and the exact installation path. Stop the server first. Deleting its data removes all accounts, groups, messages and uploads on that instance.

- **Linux service** — while the stopped unit still exists, [systemd 243 or later](https://manpages.debian.org/trixie/systemd/systemctl.1.en.html) can remove its state with `sudo systemctl clean --what=state corona.service`. Then finish removing the unit.
- **Docker** — if the recorded mount type is `volume`, inspect its name with `docker volume inspect NAME`. After shutdown, [remove only that volume](https://docs.docker.com/reference/cli/docker/volume/rm/) with `docker volume rm NAME`. Replace `NAME` with the verified data volume.
- **Mac, portable or private SSH server** — remove only the data directory identified above. Saved hosts, configuration files and backups are separate.

When retiring a public host, remove only its proxy block, DNS records and firewall rules. Keep shared Caddy settings and rules used by other services.
