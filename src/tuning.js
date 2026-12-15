// Every number of the simulation in one place. Starting values for the balance bot.

// time
export const STEP_MS = 50;
export const DT = 0.05;                 // seconds per step
export const DAY_S = 24;                // was 60, then 40; 24 s since 2026-11-24 so one building arrives per day (Ethan)
export const STEPS_PER_DAY = Math.round(DAY_S / DT);
export const secs = (s) => Math.round(s / DT);

// cars
export const V_ROAD = 1.8;              // tiles/s (slower reads better and keeps more cars on screen)
export const V_HIGHWAY = 3.6;
export const ACCEL = 2;
export const BRAKE = 4;                 // max braking
export const BRAKE_COMFORT = 3.5;       // used when planning stops
export const MIN_GAP = 0.45;            // centre to centre, soft
export const HARD_GAP = 0.32;           // never closer than this
// straight, 45, 90 degrees. A 45-degree bend is a merge and barely slows a car;
// right angles and sharper slow it hard (Ethan, 2026-11-22).
export const TURN_FACTOR = [1, 0.85, 0.3];
export const TURN_FACTOR_WIDE = 0.15;   // 135-degree turns and anything sharper (ramps, emergency turns)
// 45-degree joins (B-5): any two roads may leave a tile 45 degrees apart, so
// every pair of road ends can be connected. The two lanes that cross there take
// turns and the waiting car stops before the crossing.
export const MERGES = true;
export const MERGE_ANY = true;     // false: only a slant onto a road that runs straight through
export const ROUNDABOUT_FACTOR = 0.5;
export const ROUNDABOUT_HOLD_S = 0.8;   // a ring slot stays taken this long
export const ARRIVE_SPEED = 1.5;
export const ZONE_R = 0.3;              // half length of a crossing zone along a lane
export const LANE_OFFSET = 0.15;
export const CAR_HALF = 0.12;            // half a car, so a stopped car keeps clear of the crossing
export const STOP_D = ZONE_R + CAR_HALF; // stop line distance from a node centre
export const TUNNEL_RAMP = 0.8;     // a car waiting at the tunnel mouth stops clear of the crossing behind it (B-3; 0.5 stopped it inside)
export const HIGHWAY_RAMP = 1.5;
export const ROUTE_LOOKAHEAD = 6;       // tiles looked ahead for a car in front

// demand (Ethan 2026-12-15: one simple rule the player can learn): every workplace
// asks for a car every ASK_EVERY_S, a little more often each day, the same for all.
// A car that arrives when none is asked for is stored (up to STORE_MAX) and the next
// ask uses it up.
export const ASK_EVERY_S = 11;           // day 1
export const ASK_FASTER_PER_DAY = 0.05;  // seconds off per day: 9 s by day 41, 8 s from day 61
export const ASK_EVERY_MIN_S = 8;
export const ASK_UPGRADED = 0.7;         // an upgraded workplace asks this much sooner
export const STORE_MAX = 3;
export const UPGRADE_TRIPS = 150;
export const GRACE = 9;                 // waiting trips shown as dots before the ring starts filling
export const RING_FILL_PER_S = 0.006;   // per extra trip
export const RING_DRAIN_PER_S = 0.02;
export const STAY_S = 6;
export const REST_S = 3;
export const IDEAL_DETOUR = 1.3;        // a very good road is this much longer than the straight line
export const IDEAL_OVERHEAD_S = 1.5;    // starting, turning and crossings on a very good trip
export const NEW_WORK_DELAY_S = 30;      // a new workplace asks for nothing for its first seconds
export const DISPATCH_EVERY = 10;       // a resting house looks for work every 0.5 s
export const WARN1 = 0.75;
export const WARN2 = 0.9;

// route finding
export const WAIT_SNAP_EVERY = 200;     // steps; route costs use a snapshot of lane waits
export const LIGHT_COST_S = 1.5;
export const ROUNDABOUT_COST_S = 1.0;
export const CROSSING_COST_S = 1.2;     // plain crossings of 3+ roads are stop signs
export const STOP_DWELL_S = 0.5;        // ...and waits this long at the line before going
export const STOP_V = 0.3;              // tiles/s: 'stopped' at a stop sign (4+ road crossing, or turning at a T)
export const REROUTE_S = 45;
export const STRAND_S = 5;

// lights
export const LIGHT_MIN_GREEN_S = 3;
export const LIGHT_MAX_GREEN_S = 10;
export const LIGHT_GAP_S = 1.0;

// gridlock
export const GRIDLOCK_EVERY = 20;       // steps (1 s)
export const GRIDLOCK_LOOP_S = 5;

// roads and inventory
export const START_ROAD = 44;
export const CARD_ROAD = { light: 12, roundabout: 9, bridge: 12, tunnel: 9, highway: 9, oneway: 9, sign: 9, fast: 9, road: 15 }; // per weekly card (the average; see CARD_ROLL); weeks are 168 s since 24 s days
export const CARD_ROLL = 1 / 3;        // a card's road rolls base +- a third, middle values likelier (Ethan, 2026-11-25)
export const CARD_COUNT = { oneway: 6, fast: 6, sign: 2 }; // tools a card gives (others give 1)
export const FAST_SPEED = 1.4;         // fast lane speed, times V_ROAD
export const SIGN_LOOK = 1.6;          // tiles: a side road waits while a main-road car is this close to the crossing
export const WEEKLY_ROAD = 5;          // road tiles every Sunday, on top of the card
export const BRIDGE_MAX_WATER = 4;
export const TUNNEL_MAX = 6;
export const HIGHWAY_MIN = 4;
export const HIGHWAY_MAX = 20;            // tiles, straight distance; any angle since 2026-11-24 (was 40, straight or 45 only)

// cards
export const OFFER_SIZE = 3;
export const DOWNSIDE_CHANCE = 0.2;
export const MAIN_TOOL_WEIGHT = 2;
export const DOWNSIDE_A_ROAD = 36;
export const DOWNSIDE_A_DEMAND = 1.15;
export const DOWNSIDE_A_DAYS = 12;
export const DOWNSIDE_B_TOOLS = 2;
export const DOWNSIDE_B_BUILDINGS = 2;

// spawning
export const COLOUR_DAYS = [12, 23, 35, 47]; // a new colour's workplace and first house arrive together
export const COLOURS = ['amber', 'cyan', 'pink', 'lime', 'violet'];
export const WORK_EVERY = 5;            // every 5th building is a workplace (4 houses : 1 workplace)
export const BUILDINGS_PER_DAY = [[50, 1], [83, 2], [Infinity, 3]]; // up to day N, this many buildings a day, one at a time
export const UNLOCK_DAY = 25;          // lasting this long unlocks the next map
export const HOUSES_PER_WORK = 3;
export const WORK_START_HOUSES = 2;    // spare houses a colour needs before it gets another workplace
export const TRIGGER_ZONE_WORK_DELAY = 5; // days after a trigger zone opens before workplaces may appear there
export const SPAWN_NEAR_ANY = 7;
export const HOUSE_FROM_WORK = [5, 11]; // a new house prefers this distance (tiles) to its colour's nearest workplace
export const WORK_FROM_HOUSES = [5, 12]; // a new workplace prefers this average distance to its colour's houses

// score
export const COMMUTE_EMA = 20;
