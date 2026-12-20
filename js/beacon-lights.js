// Optional real point lights from the bots' flashing light bars.
let enabled = true;
export function setBeaconLightsEnabled(on) { enabled = !!on; }
export const beaconLightsOn = () => enabled;
