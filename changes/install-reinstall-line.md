Summary:
- The install script's end screen of a reinstall over kept data says "Installed: v0.x.y over the kept data" instead of "Upgraded: v? to v0.x.y".

### Fixed
- Install script: running the installer again after `--uninstall` (data and `.env` kept, no container) no longer prints an unknown version as "v?"; it names the reinstall and why the earlier version is unknown.
