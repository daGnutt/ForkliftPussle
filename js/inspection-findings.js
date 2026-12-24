import { repairable } from './repair.js';

export function recordBoxFindings(stack, photo) {
  stack.pen.forEach((pen, i) => {
    const report = photo.pens?.[i];
    if (report?.crash > 0 && repairable(report) && !report.barrelPart) {
      pen.reportedDamage = true;
      pen.knownCrash = report.crash; // deduction the player has been shown; stays visible until repaired
    } else { delete pen.reportedDamage; delete pen.knownCrash; }
    if (report?.barrelPart === 'base' && report.oilPct !== undefined) pen.knownOil = 50 * (1 - report.oilPct / 100);
    else delete pen.knownOil;
    if ((report?.sq || 0) > 0 || (report?.shift || 0) > 0) pen.reportedWonky = true;
    else delete pen.reportedWonky;
  });
}

export function clearReportedWonky(pens) {
  for (const pen of pens) delete pen.reportedWonky;
}
