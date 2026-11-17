# Atlas heartbeat: the proactive agent (HEARTBEAT.md, jobs/heartbeat/).
# make start | stop | restart | status | beat | logs
# make console: the Atlas console UI (apps/atlas-console), http://localhost:4748
# make app: build and install Atlas.app (the console as a native macOS app) in ~/Applications
.PHONY: start stop restart status beat logs console app

AGENT := jobs/heartbeat/agent.sh
LOGS  := $(HOME)/.local/state/lifeos/logs/heartbeat

start:    ## Schedule the heartbeat (weekdays every 30 min, 8:00-18:00)
	@$(AGENT) start

stop:     ## Unschedule it (other jobs keep running)
	@$(AGENT) stop

restart: stop start  ## Reload, e.g. after editing jobs/heartbeat/agent.sh

status:   ## Running or stopped, plus the last tick's output
	@$(AGENT) status

beat:     ## Run one tick now, in the foreground (ignores the idle precheck)
	@mkdir -p $(LOGS)
	@SKIP_PRECHECK=1 jobs/run-job.sh heartbeat; echo "exit $$?"; cat "$$(ls -t $(LOGS)/*.md | head -1)"

logs:     ## Recent heartbeat log entries
	@tail -n 40 Heartbeat/log.md 2>/dev/null || echo "no Heartbeat/log.md yet"

console:  ## Start the Atlas console at http://localhost:4748 (Ctrl-C to stop)
	@cd apps/atlas-console && npm install --silent && node server.mjs

app:      ## Build Atlas.app and install it in ~/Applications
	@apps/atlas-console/macos/build.sh
