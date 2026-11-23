// Loaded before every entry point via bunfig.toml (see modules/undiciPingShim.ts for why).
import { installUndiciPingShim } from "./modules/undiciPingShim";

installUndiciPingShim();
