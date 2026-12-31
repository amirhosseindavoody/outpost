@rem Runs when pixi activates one of outpost's environments on Windows; see pixi.toml.
@set "PATH=%PIXI_PROJECT_ROOT%\.pixi\tools\bin;%PATH%"
@rem Jason Lee's Cargo, which setup.py installs; see docs/building.md. It ignores
@rem CARGO_TARGET_DIR, so who sets that gets the usual one.
@set "OUTPOST_FAST_CARGO="
@if not defined CI if not defined CARGO_TARGET_DIR if not "%OUTPOST_CARGO%"=="stock" set "OUTPOST_FAST_CARGO=1"
@if defined OUTPOST_FAST_CARGO set "CARGO_FORK_AUTO_UPDATE=0"
@if defined OUTPOST_FAST_CARGO set "PATH=%PIXI_PROJECT_ROOT%\.pixi\tools\fast-cargo;%PATH%"
@rem Without LTO outpost.exe is linked in seconds instead of minutes. Only the
@rem downloads need it, which CI builds.
@if not defined CI if not defined CARGO_PROFILE_RELEASE_LTO set "CARGO_PROFILE_RELEASE_LTO=off"
@set "LIBCLANG_PATH=%CONDA_PREFIX%\Library\bin"
@python "%PIXI_PROJECT_ROOT%\scripts\pixi\setup.py" "%PIXI_ENVIRONMENT_NAME%" || exit 1
