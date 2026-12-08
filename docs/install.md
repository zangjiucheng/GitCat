# Install

Download from the [Releases page](https://github.com/zangjiucheng/GitCat/releases). Every platform is built from the same tag:

| Platform | Architectures | Format |
| --- | --- | --- |
| macOS | Apple Silicon, Intel | `.dmg` |
| Windows | x86_64, arm64 | `.msi` / `.exe` |
| Linux | x86_64, arm64 | `.deb`, `.rpm`, `.AppImage` |

## Unsigned builds

GitCat isn't code-signed or notarized yet, so your OS will warn about an unidentified developer. Signed builds are on the roadmap; until then, a one-time step gets you past the gate.

### macOS

- **First try:** right-click (or Control-click) GitCat in Applications → **Open**, then **Open** again.
- **macOS Sequoia (15) and newer** removed that bypass: launch once (it's blocked), then **System Settings → Privacy & Security** → **Open Anyway** next to the GitCat message.
- **"GitCat is damaged and can't be opened"** (common on Apple Silicon) — clear the quarantine flag, then launch normally:

  ```bash
  xattr -dr com.apple.quarantine /Applications/GitCat.app
  ```

### Windows

On **"Windows protected your PC"**, click **More info → Run anyway**. It may reappear after each new download.

### Linux

No gate. Make the AppImage executable (it needs FUSE, preinstalled on most desktops):

```bash
chmod +x GitCat_*.AppImage
./GitCat_*.AppImage
```

Or install a package: `sudo dpkg -i GitCat_*.deb` / `sudo rpm -i GitCat-*.rpm`.

## Building from source

You need [Rust](https://www.rust-lang.org/tools/install), [Node](https://nodejs.org) 22+ and [pnpm](https://pnpm.io); see [Development](https://github.com/zangjiucheng/GitCat#development) in the README.

```bash
git clone https://github.com/zangjiucheng/GitCat.git
cd GitCat
pnpm install
pnpm tauri dev
```

`pnpm demo` builds a practice repository at `~/gitcat-demo` — branches, tags, a submodule, stashes, a diverged remote, a deliberately conflicting branch, and a bisectable bug.
