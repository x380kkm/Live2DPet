'use strict';

// The whole loop with the real Claude Code on the test window. It takes several minutes and uses the quota of the account.
// With --follow another agent plays through the CLI, see .local/checks/player-task.json.
require('./hidden.cjs').runHidden('player.cjs', 45);
