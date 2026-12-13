#!/bin/sh
set -eu

prefix=${PREFIX:-$HOME/.local}

while [ $# -gt 0 ]; do
  case $1 in
    --prefix)
      prefix=$2
      shift 2
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

if [ -z "$prefix" ]; then
  echo "Usage: uninstall.sh --prefix DIR" >&2
  exit 2
fi

record=$prefix/share/outpost/installed.txt
if [ ! -f "$record" ]; then
  echo "No install record at $record." >&2
  exit 1
fi

while IFS= read -r line || [ -n "$line" ]; do
  case $line in
    ""|version\ [A-Za-z0-9._-]*)
      ;;
    bin/outpost|bin/outpostd)
      ;;
    *)
      echo "Refusing install record entry: $line" >&2
      exit 1
      ;;
  esac
done < "$record"

while IFS= read -r line || [ -n "$line" ]; do
  case $line in
    bin/outpost|bin/outpostd)
      rm -f "$prefix/$line"
      ;;
  esac
done < "$record"

rm -f "$record"
printf '%s\n' "$prefix"
