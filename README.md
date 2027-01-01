# Unisoul persona skills

Public, attributed persona skills authored by Unisoul.

These skills follow the [Agent Skills specification](https://agentskills.io/specification). Each skill is one folder with a `SKILL.md`, plus any helper files that sit beside it. This repository is the public, licensed source mirror. At runtime, skills are served through the Unisoul skill registry over MCP.

To install this repo into another Agent:

```sh
npx skills add https://github.com/unisoul-ai/unisoul-persona-skills
```

Or copy `skills/<name>` into that Agent's skills folder.

Skills that teach Agents to use Unisoul itself live in a separate repository, [unisoul-skills](https://github.com/unisoul-ai/unisoul-skills).

## Skills

| Skill | Description |
| --- | --- |
| [hreflang-checker](skills/hreflang-checker) | Audit hreflang and alternate tags on a multi-locale site: return links, x-default, locale codes, sitemaps, and Search Console locale mismatches. |
| [internal-linker](skills/internal-linker) | Find internal-link opportunities (orphans, thin inbound, striking-distance queries) and propose anchors and source paragraphs. |
| [competitor-watch](skills/competitor-watch) | Run a weekly diff of competitor pages and target-keyword SERPs, then recommend actions. Site rules stay in memory. |
| [backlink-gap](skills/backlink-gap) | Find domains that link to competitors but not to the site, score prospects, and draft pitches only. Never send outreach without the owner's OK. |
| [video-vo-script](skills/video-vo-script) | Write a punchy, timed voiceover script for a short product promo or explainer, as one continuous story. |
| [explainer-music-prompts](skills/explainer-music-prompts) | Turn a video script and beat timings into text-to-music prompts and a cue sheet. |
| [brand-kit-to-hyperframes](skills/brand-kit-to-hyperframes) | Turn a Figma brand kit into on-brand HyperFrames storyboard frames or a composition, without inventing brand tokens. |
| [speaker-sandwich-compositing](skills/speaker-sandwich-compositing) | Turn a face-to-camera clip into a short where HyperFrames graphics sit behind, beside and in front of the speaker. |

## Licence

Unisoul-authored content in this repository is licensed under [CC-BY-4.0](LICENSE). The [speaker-sandwich-compositing](skills/speaker-sandwich-compositing) skill and its scripts are licensed under [MIT](skills/speaker-sandwich-compositing/LICENSE). Third-party works that these skills paraphrase or link to keep their own licences; see [NOTICE](NOTICE).
