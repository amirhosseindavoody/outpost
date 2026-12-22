#!/bin/sh
# Reads {"method","args"} on stdin and prints a form view.
input=$(cat)
method=$(printf '%s' "$input" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
path=$(printf '%s' "$input" | sed -n 's/.*"path":"\([^"]*\)".*/\1/p')
file=${path:-data/todo.note}
case "$method" in
  add)
    note=$(printf '%s' "$input" | sed -n 's/.*"note":"\([^"]*\)".*/\1/p')
    [ -n "$note" ] && printf '%s\n' "$note" >> "$file"
    ;;
  clear) : > "$file" ;;
esac
count=$(grep -c . "$file" 2>/dev/null || echo 0)
items=$(grep . "$file" 2>/dev/null | sed 's/\\/\\\\/g; s/"/\\"/g; s/.*/"&"/' | paste -sd, -)
printf '{"title":"Notes in %s","items":[{"type":"text","text":"%s notes","style":"heading"},{"type":"list","items":[%s]},{"type":"input","name":"note","label":"New note","placeholder":"Write a note"},{"type":"button","label":"Add","method":"add","primary":true},{"type":"button","label":"Clear","method":"clear"},{"type":"table","columns":["method","file"],"rows":[["%s","%s"]]}]}\n' "$file" "$count" "$items" "${method:-render}" "$file"
