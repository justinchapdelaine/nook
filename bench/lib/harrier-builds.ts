// Which Harrier models are packed into the bench, for the page. Apart from harrier.ts, which runs
// them in the hosts, so the page doesn't load WebLLM.
import type { HarrierBuild } from "./protocol";

const IDS = ["harrier-0.6b", "harrier-270m"];
/** Where a model's files are packed. WebLLM looks for them under resolve/<version>/. */
export const harrierFolder = (id: string) => `/harrier/${id}/resolve/main/`;

/** The Harrier models in this package, none for a bench built without them. */
export async function harrierBuilds(): Promise<HarrierBuild[]> {
  const builds: HarrierBuild[] = [];
  for (const id of IDS) {
    try {
      const response = await fetch(`${harrierFolder(id)}build.json`);
      if (response.ok) builds.push(await response.json());
    } catch {
      // A missing file in an extension package fails the fetch instead of answering 404.
    }
  }
  return builds;
}
