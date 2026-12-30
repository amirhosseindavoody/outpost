# Runs when pixi activates one of outpost's environments on Linux or macOS; see
# pixi.toml. bash and zsh source it, so it must not leave options or names behind.

export PATH="$PIXI_PROJECT_ROOT/.pixi/tools/bin:$PATH"
case $(uname -s) in
  Linux)
    # The C compiler that belongs to the environment's libraries, for crates
    # with C in them and for static programs.
    export CC_x86_64_unknown_linux_gnu=x86_64-conda-linux-gnu-cc
    export CC_aarch64_unknown_linux_gnu=aarch64-conda-linux-gnu-cc
    export CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_LINKER=x86_64-conda-linux-gnu-cc
    export XWIN_CACHE_DIR="$PIXI_PROJECT_ROOT/.pixi/tools/xwin"
    ;;
esac

if ! python "$PIXI_PROJECT_ROOT/scripts/pixi/setup.py" "$PIXI_ENVIRONMENT_NAME"; then
  # pixi runs this from a script of its own and shows what setup.py said only
  # when that script ends here. A shell that evaluates `pixi shell-hook` goes on.
  case $0 in
    */activation.sh) exit 1 ;;
    *) return 1 ;;
  esac
fi
