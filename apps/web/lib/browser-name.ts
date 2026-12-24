const BROWSERS: [RegExp, string][] = [[/Edg(?:e|A|iOS)?\//, "Edge"], [/OPR\//, "Opera"], [/(?:Firefox|FxiOS)\//, "Firefox"], [/SamsungBrowser\//, "Samsung Internet"], [/(?:Chrome|CriOS)\//, "Chrome"], [/Safari\//, "Safari"]];
const SYSTEMS: [RegExp, string][] = [[/iPhone/, "iPhone"], [/iPad/, "iPad"], [/Android/, "Android"], [/Windows/, "Windows"], [/Mac OS X/, "Mac"], [/CrOS/, "ChromeOS"], [/Linux/, "Linux"]];

/** Enough to tell someone's own browsers apart: "Firefox on Windows". */
export function browserName(agent: string): string {
  const find = (all: [RegExp, string][]) => all.find(([r]) => r.test(agent))?.[1];
  const system = find(SYSTEMS);
  return `${find(BROWSERS) ?? "A browser"}${system ? ` on ${system}` : ""}`;
}
