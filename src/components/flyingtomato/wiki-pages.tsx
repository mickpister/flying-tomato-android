import type { ReactNode } from "react";
import { Card } from "./ui";

const BUG = "report_flying_tomato_bugs@gobbledygook.me";
const SOL_FEE = "2MatoPuRcWersfTkPBV2pSKmsbsQsvdEvXoWgh3L3Gog";
const ETH_FEE = "0x827775027B4A7e427906db276EEF64D472cC2eFc";

function StepCard({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <Card>
      <p className="text-sm font-medium text-fg">
        {n}. {title}
      </p>
      <div className="mt-2 grid gap-2 text-sm text-muted">{children}</div>
    </Card>
  );
}

function AskCard({ q, children }: { q: string; children: ReactNode }) {
  return (
    <Card>
      <p className="text-sm font-medium text-fg">{q}</p>
      <div className="mt-2 grid gap-2 text-sm text-muted">{children}</div>
    </Card>
  );
}

function TechCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <p className="text-sm font-medium text-fg">{title}</p>
      <div className="mt-2 grid gap-2 text-sm text-muted">{children}</div>
    </Card>
  );
}

function FeeAddress({ value }: { value: string }) {
  return <p className="break-all font-mono text-xs text-fg">{value}</p>;
}

function BugLink() {
  return (
    <a className="break-all text-clove" href={`mailto:${BUG}`}>
      {BUG}
    </a>
  );
}

export function WikiStart() {
  return (
    <div className="grid gap-3">
      <Card>
        <h2 className="text-lg text-fg">How to</h2>
        <p className="mt-1 text-sm text-muted">Do these steps in order. Read one card at a time.</p>
      </Card>
      <StepCard n={1} title="Make the 24 words">
        <p>Tap the box.</p>
        <p>Drag your finger in the box until it says 100%.</p>
        <p>The phone uses that drag to pick your 24 words.</p>
        <p>Another person will not get the same words.</p>
      </StepCard>
      <StepCard n={2} title="Write the words down">
        <p>Write the 24 words on paper, in order, from word 1 to word 24.</p>
        <p>Do not put the words in a chat.</p>
        <p>Do not send the words to anyone.</p>
      </StepCard>
      <StepCard n={3} title="Create a Solana address">
        <p>Open Wallet and add a Solana address, the place that holds Solana, one kind of coin.</p>
      </StepCard>
      <StepCard n={4} title="Create an Ethereum address">
        <p>Open Wallet and add an Ethereum address, the place that holds Ethereum, another kind of coin.</p>
      </StepCard>
      <StepCard n={5} title="Fund them">
        <p>Fund means you put coins in.</p>
        <p>Send Solana, one kind of coin, to the Solana address.</p>
        <p>Send Ethereum, another kind of coin, to the Ethereum address.</p>
        <p>An empty place cannot pay.</p>
      </StepCard>
      <StepCard n={6} title="Pay a thread fee from the phone">
        <p>A thread is a public room, not a private chat.</p>
        <p>Other people can read a public room.</p>
        <p>A private chat stays with the people in it.</p>
        <p>A fee is the coins you pay to open the room.</p>
        <p>The fee is 0.05 SOL, the Solana coin, and Solana is one kind of coin.</p>
        <p>If this phone has enough coins (and container relay is active), tap Flying Tomato under Pay now.</p>
      </StepCard>
      <StepCard n={7} title="Pay with the Phantom icon">
        <p>The Phantom icon, the purple picture labeled Phantom, opens Phantom, an app that holds Solana, one kind of coin.</p>
        <p>Tap the picture, then tap Approve, which means yes, to send the coins.</p>
      </StepCard>
      <StepCard n={8} title="Pay with the MetaMask icon">
        <p>The MetaMask icon, the orange picture labeled MetaMask, opens MetaMask, an app that holds Ethereum, another kind of coin.</p>
        <p>Tap the picture, then say yes in MetaMask to send the coins.</p>
      </StepCard>
      <StepCard n={9} title="Open a shop">
        <p>Name the shop.</p>
        <p>Pay 0.1 SOL, the Solana coin, and Solana is one kind of coin.</p>
        <p>A shop holds 15 pictures, 2 MB each, and 2 MB is about one photo.</p>
        <p>A shop has no video.</p>
      </StepCard>
      <StepCard n={10} title="Send an encrypted file in Swarm Files">
        <p>Tap More and open Swarm Files (or open Swarm Files from Chats).</p>
        <p>The file is encrypted locally with AES-256-GCM and split into RS(4+2) 512-byte cells before leaving this phone.</p>
        <p>Copy the sealed share token and send it inside a private chat so your contact can recover and decrypt the file.</p>
      </StepCard>
      <StepCard n={11} title="Save wallet.dat and the container backup">
        <p>Save wallet.dat, the coin file.</p>
        <p>Also save the container backup, a saved copy of the box that holds your room or shop.</p>
        <p>You need both the 24 words and wallet.dat.</p>
        <p>The words alone do not bring the coins back.</p>
        <p>The file alone does not open.</p>
      </StepCard>
    </div>
  );
}

export function WikiAsk() {
  return (
    <div className="grid gap-3">
      <Card>
        <h2 className="text-lg text-fg">Questions</h2>
        <p className="mt-1 text-sm text-muted">Short answers. One card each.</p>
      </Card>
      <AskCard q="Where does the fee go?">
        <p>The fee, the coins you pay, goes to the published network addresses, the public coin places written down for everyone to see.</p>
        <p>Solana coins, one kind of coin, go here:</p>
        <FeeAddress value={SOL_FEE} />
        <p>Ethereum coins, another kind of coin, go here:</p>
        <FeeAddress value={ETH_FEE} />
      </AskCard>
      <AskCard q="What if the balance is zero?">
        <p>A balance of zero means the wallet, the place that holds coins, has no coins.</p>
        <p>This phone cannot pay.</p>
        <p>Add coins first, or pay from Phantom or MetaMask, other apps that hold coins, if that app has coins.</p>
      </AskCard>
      <AskCard q="Why does a thread vanish when the host phone is off?">
        <p>A thread is a public room.</p>
        <p>The host is the phone that opened that room.</p>
        <p>The room stays up only while that phone is on.</p>
        <p>When that phone is off, other people cannot see the room.</p>
        <p>It can come back when that phone is on again.</p>
      </AskCard>
      <AskCard q="Why should a private chat not be published?">
        <p>Publish means putting words where other people can read them.</p>
        <p>A private chat is only for the people in it.</p>
        <p>A thread is a public room.</p>
        <p>Do not put a private chat in a public room.</p>
      </AskCard>
      <AskCard q="What is the container backup?">
        <p>The container backup is a saved copy of the container, the box that holds your thread or your shop.</p>
        <p>You download that file after you pay.</p>
      </AskCard>
      <AskCard q="What if I skip the backup?">
        <p>Skip means you do not download the saved copy now.</p>
        <p>You must keep a copy yourself.</p>
        <p>A new phone cannot bring the room or shop back without that file, the 24 words, and wallet.dat, the coin file.</p>
      </AskCard>
      <AskCard q="How do I bring it back?">
        <p>To restore, which means bring it back, you need three things.</p>
        <p>You need wallet.dat, the coin file.</p>
        <p>You need the 24 words.</p>
        <p>You need the container file, the saved box.</p>
        <p>One of them alone brings nothing back.</p>
      </AskCard>
      <AskCard q="What does the Phantom icon do?">
        <p>The Phantom icon, the purple picture labeled Phantom, opens the Phantom app.</p>
        <p>Tap it to pay Solana coins, one kind of coin, from the Phantom app.</p>
        <p>You see Approve, which means yes, or Reject, which means no.</p>
      </AskCard>
      <AskCard q="What does the MetaMask icon do?">
        <p>The MetaMask icon, the orange picture labeled MetaMask, opens the MetaMask app.</p>
        <p>Tap it to pay Ethereum coins, another kind of coin, from that app.</p>
        <p>Say yes in MetaMask to send the coins.</p>
      </AskCard>
      <AskCard q="What is the bug email?">
        <p>
          A bug is something that broke. Mail <BugLink />.
        </p>
        <p>Say what you tapped and what you saw.</p>
        <p>Do not send the 24 words.</p>
        <p>Do not send a key, the secret that spends coins.</p>
      </AskCard>
      <AskCard q="Why is the app not on the Play Store?">
        <p>The Play Store is Google's shop for phone apps.</p>
        <p>This app is not in that shop.</p>
        <p>You install the file yourself.</p>
        <p>The phone may warn you.</p>
        <p>That warning only means Google did not give you the file.</p>
      </AskCard>
      <AskCard q="How do I know I have the new build?">
        <p>A build is the copy of the app you installed.</p>
        <p>Look at the bottom navigation bar: Chats, Calls, People, Wallet, and More.</p>
        <p>Tap More to open Swarm Files, Forum, Market, Send, Exchange, NFTs, Sites, Node, Route Lab, Alerts, and Wiki.</p>
      </AskCard>
      <AskCard q="Do I need both the 24 words and wallet.dat?">
        <p>Yes. You need both.</p>
        <p>wallet.dat is the coin file.</p>
        <p>The words without the file do not bring the coins back.</p>
        <p>The file without the words does not open.</p>
      </AskCard>
    </div>
  );
}

export function WikiTech() {
  return (
    <div className="grid gap-3">
      <Card>
        <h2 className="text-lg text-fg">How it works</h2>
        <p className="mt-1 text-sm text-muted">The real parts, in plain words.</p>
      </Card>
      <TechCard title="The phone holds the keys">
        <p>The phone holds the keys, the secrets that spend your coins and open your files.</p>
        <p>The keys stay on this phone.</p>
      </TechCard>
      <TechCard title="A site cannot see the 24 words">
        <p>A site, a web page, cannot see the 24 words.</p>
        <p>The words stay on this phone.</p>
      </TechCard>
      <TechCard title="Connect shows Approve or Reject">
        <p>A connect request, the ask to link Phantom or MetaMask, coin apps, shows Approve, which means yes, or Reject, which means no.</p>
      </TechCard>
      <TechCard title="A payment is not a note">
        <p>A payment is a real chain transaction, a coin payment written on the public list.</p>
        <p>It is not a note you typed.</p>
      </TechCard>
      <TechCard title="Where Solana fees go">
        <p>Solana fees, the coins you pay in Solana, one kind of coin, go to this published address, a public place written down for everyone:</p>
        <FeeAddress value={SOL_FEE} />
      </TechCard>
      <TechCard title="Where Ethereum fees go">
        <p>Ethereum fees, the coins you pay in Ethereum, another kind of coin, go to this published address, a public place written down for everyone:</p>
        <FeeAddress value={ETH_FEE} />
      </TechCard>
      <TechCard title="Thread fee">
        <p>A thread is a public room, not a private chat.</p>
        <p>The thread fee, the coins you pay to open that room, is 0.05 SOL, the Solana coin, and Solana is one kind of coin.</p>
      </TechCard>
      <TechCard title="Shop fee">
        <p>The shop fee, the coins you pay to open a shop, is 0.1 SOL, the Solana coin, and Solana is one kind of coin.</p>
      </TechCard>
      <TechCard title="Swap fee">
        <p>A swap is a trade of one coin for another coin.</p>
        <p>The swap fee is 0.25 percent, which is 25 cents out of every 100 dollars.</p>
      </TechCard>
      <TechCard title="If something broke">
        <p>
          Mail <BugLink />.
        </p>
        <p>Say what you tapped and what you saw.</p>
        <p>Do not send the 24 words.</p>
        <p>Do not send a key, the secret that spends coins.</p>
      </TechCard>
    </div>
  );
}
