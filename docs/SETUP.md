# A computer to develop on

What this project needs on Linux or a Mac, installed with [mise](https://mise.jdx.dev). Nothing of this is for the car.

```sh
sudo pacman -S mise                     # CachyOS, Arch; others: https://mise.jdx.dev/installing-mise.html
git clone https://github.com/cosminmocan/idrive7-tidal.git
cd idrive7-tidal
mise trust                              # you have looked at mise.toml: it may now run
mise bootstrap --dry-run                # what it would do
mise bootstrap                          # does it; asks for your password for the system's packages
```

Then let your shell find the tools, once, and open a new terminal:

```sh
echo 'eval "$(mise activate bash)"' >> ~/.bashrc          # zsh: ~/.zshrc, activate zsh
echo 'mise activate fish | source' >> ~/.config/fish/config.fish   # fish, CachyOS' default
```

`mise bootstrap` can be run again at any time; what is there is left alone. It does three things:

1. **The system's packages** (`[bootstrap.packages]`): Docker, a browser, ffmpeg, the compiler and ALSA with pacman; the same without
   Docker and the browser with apt. `mise bootstrap --skip packages` leaves the system as it is.
2. **The tools** (`[tools]`): Node, Python, uv, the GitHub CLI and kingfisher, for this folder only, in the versions and with the checksums of
   `mise.lock`.
3. **The project**: the Python packages (`uv sync`), the git hooks (`make hooks`), and `tools/setup-check.sh`, which lists what is
   there and, for what is missing, the command. It ends with an error while something is.

Two things it only tells you, and never does by itself: to start Docker and to put you in the `docker` group (that group is as good
as root), and to give your commits an address that is not your own.

`make lint`, the tests and the car's packages need Docker only: their compilers and linters are in images with pinned versions.

**A newer version of a tool:** change it in `mise.toml`, then `mise lock --bump <tool>` and `mise install`. kingfisher's is also in
`.github/workflows/test.yml` and Node's in `tools/lint.sh`; `tests/setup.test.js` says when they differ.
