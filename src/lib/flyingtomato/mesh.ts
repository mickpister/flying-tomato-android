import { contentHash, generateAgreement, generateRelayKeys, newId } from "./crypto";
import type { Channel, Peer, Post, Relay } from "./types";

export const LAB_HANDLES = ["mara", "ivo", "sera", "jonah", "nia", "bob"] as const;

export function isLabAddress(address: string): boolean {
  return LAB_HANDLES.some((handle) => address === `${handle}@flyingtomato`);
}

function peer(
  name: string,
  handle: string,
  role: string,
  about: string,
  trusted: boolean,
): Peer {
  const keys = generateAgreement();
  return {
    address: `${handle}@flyingtomato`,
    name,
    role,
    about,
    trusted,
    lab: true,
    xSecret: keys.xSecret,
    xPub: keys.xPub,
    kemSecret: keys.kemSecret,
    kemPub: keys.kemPub,
    edPub: keys.edPub,
  };
}

function relay(name: string, region: string): Relay {
  return { id: newId(4), name, region, ...generateRelayKeys() };
}

export function createMesh(): { relays: Relay[]; peers: Peer[] } {
  return {
    relays: [
      relay("Clove Lisbon", "Lisbon"),
      relay("Clove Nairobi", "Nairobi"),
      relay("Clove Busan", "Busan"),
      relay("Clove Quito", "Quito"),
      relay("Clove Reykjavík", "Reykjavík"),
    ],
    peers: [
      {
        address: "bob@flyingtomato",
        name: "Bob Example",
        role: "Example",
        about: "Not a person. Search an @name to see who is online.",
        trusted: false,
        lab: true,
        xSecret: "",
        xPub: "",
        kemSecret: "",
        kemPub: "",
        edPub: "",
      },
    ],
  };
}

export function createDirectoryContent(now = Date.now()): { channels: Channel[]; posts: Post[] } {
  const channels: Channel[] = [
    {
      id: "admissions",
      name: "Admissions",
      about: "Invitation policy. Enrollment is not open, and an address is not an identity.",
      owner: "mara@flyingtomato",
    },
    {
      id: "routing",
      name: "Routing notes",
      about: "What a garlic hop is allowed to learn, and what it is not.",
      owner: "ivo@flyingtomato",
    },
    {
      id: "keys",
      name: "Key ceremony",
      about: "Public fingerprints and certificate practice. No private keys.",
      owner: "sera@flyingtomato",
    },
  ];
  const drafts = [
    {
      channelId: "admissions",
      title: "Approval before trust",
      body: "A new endpoint is not trusted because it knows your address. Accept the introduction, then compare the fingerprint on a second channel.",
      author: "mara@flyingtomato",
    },
    {
      channelId: "routing",
      title: "What a hop can see",
      body: "Each relay receives one layer. After the tag checks, it learns the next hop identifier and an opaque inner ciphertext. It does not learn the message or the full path.",
      author: "ivo@flyingtomato",
    },
    {
      channelId: "routing",
      title: "Traffic analysis still exists",
      body: "Layered encryption is not anonymity. Timing, volume, and repeated paths can still correlate a conversation. This lab does not claim otherwise.",
      author: "ivo@flyingtomato",
    },
    {
      channelId: "keys",
      title: "The root does not encrypt mail",
      body: "RSA-4096 signs subordinate certificates. Mail keys are per message: X25519 mixed with ML-KEM-768, then AES-256-GCM. The root private key stays inside the tunnel.",
      author: "sera@flyingtomato",
    },
  ];
  const posts: Post[] = drafts.map((draft, index) => ({
    id: `seed-${index}`,
    ...draft,
    at: now - (drafts.length - index) * 3600_000,
    hash: contentHash(draft.author, draft.title, draft.body),
  }));
  return { channels, posts };
}

export function peerReply(name: string, incoming: string): string {
  const text = incoming.toLowerCase();
  if (text.includes("hello") || text.includes("hi ")) {
    return `${name}: hello. This reply is a new hybrid encapsulation. Your previous message key was discarded.`;
  }
  if (text.includes("garlic") || text.includes("hop") || text.includes("route")) {
    return `${name}: the relays learned a next hop and a ciphertext length. I learned the sentence. Those are different privileges.`;
  }
  if (text.includes("root") || text.includes("rsa") || text.includes("cert")) {
    return `${name}: the root signed your device. It did not encrypt this sentence, and I never saw the root private key.`;
  }
  if (text.includes("voice") || text.includes("call")) {
    return `${name}: a voice frame needs its own media key. Do not reuse the identity key for audio.`;
  }
  return `${name}: read ${incoming.length} characters under a fresh X25519 and ML-KEM-768 seal. The mailbox stored ciphertext only.`;
}
