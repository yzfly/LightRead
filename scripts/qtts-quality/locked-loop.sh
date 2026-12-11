#!/bin/bash
# Runs a resumable command in slices under the machine's heavy-work lock until it prints "LEFT 0".
# usage: locked-loop.sh <log> <command...>     (the command must honour BUDGET_S and print "LEFT <n>")
log=$1; shift
while :; do
  BUDGET_S=${BUDGET_S:-380} flock -o /tmp/heavy.lock nice -n 10 "$@" >> "$log" 2>&1
  tail -1 "$log" | grep -q '^LEFT 0' && break
  tail -1 "$log" | grep -q '^LEFT' || { echo "FAILED" >> "$log"; exit 1; }
done
echo DONE >> "$log"
