@rem Runs when pixi activates one of outpost's environments on Windows; see pixi.toml.
@set "PATH=%PIXI_PROJECT_ROOT%\.pixi\tools\bin;%PATH%"
@set "LIBCLANG_PATH=%CONDA_PREFIX%\Library\bin"
@python "%PIXI_PROJECT_ROOT%\scripts\pixi\setup.py" "%PIXI_ENVIRONMENT_NAME%" || exit 1
