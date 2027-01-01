export const PROVIDER_DEFINITIONS = [
  {
    id: "mespeak",
    name: "meSpeak local",
    license: "GPL-3.0",
    optional: false,
    languages: ["en", "pt", "es", "fr", "de", "it"],
    note: "Current default; retain its license and notices.",
  },
  {
    id: "vozz-pt",
    name: "Vozz formant synthesizer",
    license: "Apache-2.0",
    optional: true,
    languages: ["pt-BR"],
    note: "Optional local provider. Install separately with the documented ignore-scripts command; not a neural voice or a multilingual replacement.",
  },
];

export function getProviderDefinition(id) {
  return PROVIDER_DEFINITIONS.find((provider) => provider.id === id);
}

export function listProviders() {
  return PROVIDER_DEFINITIONS.map((provider) => ({ ...provider }));
}
