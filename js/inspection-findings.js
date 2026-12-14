import { repairable } from './repair.js';

export function recordBoxFindings(stack, photo) {
  stack.pen.forEach((pen, i) => {
    const report = photo.pens?.[i];
    if (report?.crash > 0 && repairable(report)) pen.reportedDamage = true;
    else delete pen.reportedDamage;
    if ((report?.sq || 0) > 0 || (report?.shift || 0) > 0) pen.reportedWonky = true;
    else delete pen.reportedWonky;
  });
}

export function clearReportedWonky(pens) {
  for (const pen of pens) delete pen.reportedWonky;
}
