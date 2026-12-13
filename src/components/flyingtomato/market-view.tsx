import { useEffect, useState } from "react";
import { legacyClearnet, networkNotice } from "@/lib/flyingtomato/directory";
import { useFlyingTomato } from "@/lib/flyingtomato/store";
import { exportContainer, restoreContainer } from "@/lib/flyingtomato/container";
import { ethText, proveEth, proveSol, threadQuote } from "@/lib/flyingtomato/forum";
import {
  bindShop,
  digitalOk,
  findShops,
  imageOk,
  listOrders,
  listShops,
  payShopEth,
  payShopSol,
  proofFrom,
  recordOrder,
  saveShop,
  seedShop,
  SHOP_LAMPORTS,
  shopQuoteWei,
  type BuyerOrder,
  type Shop,
  type ShopItem,
  type SignedMarketCard,
} from "@/lib/flyingtomato/market";
import { seedExempt } from "@/lib/flyingtomato/seed-cert";
import {
  hasInjectedMetaMask,
  hasInjectedPhantom,
  metaMaskPayWithPayer,
  metaMaskSend,
  openMetaMaskSend,
  openNetworkSolanaPay,
  phantomPay,
  phantomSend,
  readLinked,
} from "@/lib/flyingtomato/external-wallets";
import { readAnnouncements } from "@/lib/flyingtomato/presence";
import { armLocalVault } from "@/lib/flyingtomato/vault";
import { amountUnits, openWalletDat, readBalance, transferSolana } from "@/lib/flyingtomato/wallets";
import { BackupOffer, MetaMaskIcon, PayChoice, PhantomIcon, TomatoMark, VerifyTxClaim } from "./pay-gate";
import { Button, Card } from "./ui";

function download(name: string, text: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  link.download = name;
  link.click();
  URL.revokeObjectURL(link.href);
}

function sellerAddressFor(host: string, unit: "SOL" | "ETH"): string {
  const chain = unit === "SOL" ? "sol" : "eth";
  const card = readAnnouncements().find((item) => item.handle.toLowerCase() === host.toLowerCase());
  const wallet = card?.wallets?.find((item) => item.chain === chain);
  return wallet?.address ?? "";
}

export function MarketView() {
  const secrets = useFlyingTomato((s) => s.secrets);
  const listWallets = useFlyingTomato((s) => s.listWallets);
  const noteProof = useFlyingTomato((s) => s.noteProof);
  const exportWalletDat = useFlyingTomato((s) => s.exportWalletDat);
  const sendToAddress = useFlyingTomato((s) => s.sendToAddress);
  const [shops, setShops] = useState<Shop[]>([]);
  const [found, setFound] = useState<(SignedMarketCard & { at: number })[]>([]);
  const [selectedShop, setSelectedShop] = useState<(SignedMarketCard & { at: number }) | null>(null);
  const [selectedItem, setSelectedItem] = useState<SignedMarketCard["items"][number] | null>(null);
  const [checkoutRecipient, setCheckoutRecipient] = useState("");
  const [deliveryNote, setDeliveryNote] = useState("");
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [confirmedOrder, setConfirmedOrder] = useState<BuyerOrder | null>(null);
  const [orders, setOrders] = useState<BuyerOrder[]>(() => listOrders());
  const [title, setTitle] = useState("");
  const [query, setQuery] = useState("");
  const [eth, setEth] = useState("");
  const [note, setNote] = useState("");
  const [paying, setPaying] = useState(false);
  const [linked, setLinked] = useState(readLinked);
  const [current, setCurrent] = useState<string | null>(null);
  const [seeding, setSeeding] = useState<string | null>(null);
  const [itemName, setItemName] = useState("");
  const [price, setPrice] = useState("");
  const [kind, setKind] = useState<"digital" | "physical">("physical");
  const [unit, setUnit] = useState<"SOL" | "ETH">("SOL");
  const [address, setAddress] = useState("");
  const [pendingImage, setPendingImage] = useState<ShopItem["image"] | undefined>(undefined);
  const [pendingDigital, setPendingDigital] = useState<ShopItem["digital"] | undefined>(undefined);
  const [walletFile, setWalletFile] = useState("");
  const [containerFile, setContainerFile] = useState("");
  const [offer, setOffer] = useState(false);
  const shop = shops.find((item) => item.id === current) ?? null;
  const wallets = secrets ? listWallets() : [];
  const sol = wallets.find((item) => item.chain === "sol");
  const ethWallet = wallets.find((item) => item.chain === "eth");
  const relayPaused = !legacyClearnet();
  const isExempt = Boolean(secrets && seedExempt(secrets.handle));
  const paidDisabled = relayPaused && !isExempt;
  const pauseMessage =
    networkNotice() ||
    (relayPaused
      ? "Public marketplace relay is paused until it moves to containers over I2P. Paid on-chain shop fees are disabled so you will not burn SOL or ETH into a paused relay."
      : null);

  function reload() {
    if (!secrets) return;
    setShops(listShops(secrets.mnemonic, secrets.keyring));
  }

  useEffect(() => {
    void threadQuote()
      .then((quote) => setEth(ethText(shopQuoteWei(quote.ethWei))))
      .catch(() => undefined);
    setLinked(readLinked());
    reload();
  }, [secrets]);

  useEffect(() => {
    const onPhantomReturn = (event: Event) => {
      if (!secrets) return;
      const sig = String((event as CustomEvent).detail ?? "");
      if (sig.length < 60) return;
      const raw = sessionStorage.getItem("tomato.shop.draft");
      if (!raw) return;
      const draft = JSON.parse(raw) as { title?: string };
      const payer = readLinked().phantom ?? "";
      if (!draft.title) return;
      setPaying(true);
      setNote("Confirming Phantom shop payment on chain…");
      void proveSol(sig, payer, SHOP_LAMPORTS)
        .then(async () => {
          sessionStorage.removeItem("tomato.shop.draft");
          await finishPaid({ chain: "sol", tx: sig, payer: payer || "phantom" }, draft.title!);
        })
        .catch((err) => setNote(err instanceof Error ? err.message : "Could not verify Phantom shop payment."))
        .finally(() => setPaying(false));
    };
    window.addEventListener("tomato-phantom", onPhantomReturn);
    return () => window.removeEventListener("tomato-phantom", onPhantomReturn);
  }, [secrets]);

  useEffect(() => {
    if (!secrets || !seeding) return;
    const beat = () => {
      const row = listShops(secrets.mnemonic, secrets.keyring).find((item) => item.id === seeding);
      if (row) void seedShop(secrets.edSecret, row).catch(() => undefined);
    };
    beat();
    const timer = window.setInterval(beat, 8000);
    return () => window.clearInterval(timer);
  }, [secrets, seeding]);

  async function finishPaid(paid: { chain: "sol" | "eth"; tx: string; payer: string; wei?: string }, shopTitle?: string) {
    if (!secrets) return;
    const cleanTitle = (shopTitle ?? title).trim();
    if (!cleanTitle) return;
    const id = Math.random().toString(16).slice(2, 10);
    const next = bindShop(secrets.edSecret, secrets.edPub, secrets.handle, { id, title: cleanTitle, items: [], proof: paid });
    saveShop(secrets.mnemonic, secrets.keyring, next);
    noteProof(proofFrom(next));
    reload();
    setCurrent(id);
    setSeeding(id);
    setTitle("");
    setOffer(true);
    setNote("");
  }

  async function openShop() {
    if (!secrets || !title.trim()) {
      if (!title.trim()) setNote("Name the shop first.");
      return;
    }
    if (seedExempt(secrets.handle)) {
      await finishPaid({ chain: "sol", tx: "seed", payer: secrets.handle });
      return;
    }
    if (relayPaused) {
      setNote(pauseMessage ?? "Paid shop creation is disabled while the legacy clearnet relay is paused.");
      return;
    }
    setPaying(true);
    setNote("Paying 0.1 SOL from the wallet on this phone.");
    try {
      let paid: { chain: "sol" | "eth"; tx: string; payer: string; wei?: string } | null = null;
      if (sol) {
        const bal = await readBalance("sol", sol.address);
        if (bal.units >= SHOP_LAMPORTS) {
          paid = { chain: "sol", tx: await payShopSol(secrets.mnemonic, secrets.keyring, sol), payer: sol.address };
        }
      }
      if (!paid && ethWallet) {
        const bal = await readBalance("eth", ethWallet.address);
        const quote = await threadQuote();
        if (bal.units >= shopQuoteWei(quote.ethWei)) {
          const got = await payShopEth(secrets.mnemonic, secrets.keyring, ethWallet);
          paid = { chain: "eth", ...got, payer: ethWallet.address };
        }
      }
      if (!paid?.tx) {
        if (!sol && !ethWallet) setNote("No Solana or Ethereum wallet on this phone. Pay with Phantom or MetaMask.");
        else setNote("This phone's wallet does not cover 0.1 SOL. Pay with Phantom or MetaMask.");
        return;
      }
      await finishPaid(paid);
    } catch (err) {
      setNote(err instanceof Error ? err.message : "The marketplace was not opened.");
    } finally {
      setPaying(false);
    }
  }

  async function payShopWithPhantom() {
    if (paidDisabled) {
      setNote(pauseMessage ?? "Paid shop creation is disabled while the legacy clearnet relay is paused.");
      return;
    }
    if (!secrets) {
      setNote("Open the account first.");
      return;
    }
    const clean = title.trim();
    if (!clean) {
      setNote("Name the shop first.");
      return;
    }
    sessionStorage.setItem("tomato.shop.draft", JSON.stringify({ title: clean }));
    const savedPayer = readLinked().phantom ?? "";
    if (!savedPayer && !hasInjectedPhantom()) {
      openNetworkSolanaPay(SHOP_LAMPORTS, "Marketplace");
      setNote("Phantom opened via Solana Pay. After confirming, paste the transaction signature in 'Already paid? Verify TX hash' below.");
      return;
    }
    setPaying(true);
    setNote("Requesting 0.1 SOL payment from Phantom…");
    try {
      const { signature, payer } = await phantomPay(savedPayer, SHOP_LAMPORTS);
      setLinked(readLinked());
      if (!signature) {
        setNote("Phantom is opening. Approve the payment there, or paste your confirmed signature below.");
        return;
      }
      setNote("Confirming Solana payment on chain…");
      await proveSol(signature, payer, SHOP_LAMPORTS);
      sessionStorage.removeItem("tomato.shop.draft");
      await finishPaid({ chain: "sol", tx: signature, payer }, clean);
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Phantom payment was not verified. If you already paid, paste the signature below.");
    } finally {
      setPaying(false);
    }
  }

  async function payShopWithMetaMask() {
    if (paidDisabled) {
      setNote(pauseMessage ?? "Paid shop creation is disabled while the legacy clearnet relay is paused.");
      return;
    }
    if (!secrets) {
      setNote("Open the account first.");
      return;
    }
    const clean = title.trim();
    if (!clean) {
      setNote("Name the shop first.");
      return;
    }
    sessionStorage.setItem("tomato.shop.draft", JSON.stringify({ title: clean }));
    setPaying(true);
    try {
      const quote = await threadQuote();
      const wei = shopQuoteWei(quote.ethWei);
      if (!hasInjectedMetaMask()) {
        openMetaMaskSend(wei);
        setNote("MetaMask opened externally. After it confirms, paste the 0x transaction hash in 'Already paid? Verify TX hash' below.");
        return;
      }
      setNote("Requesting Ethereum payment from MetaMask…");
      const { hash, payer } = await metaMaskPayWithPayer(readLinked().metamask ?? "", wei);
      setLinked(readLinked());
      setNote("Waiting for Ethereum confirmation…");
      await proveEth(hash, payer, wei);
      sessionStorage.removeItem("tomato.shop.draft");
      await finishPaid({ chain: "eth", tx: hash, payer, wei: wei.toString() }, clean);
    } catch (err) {
      setNote(err instanceof Error ? err.message : "MetaMask payment was not verified. If you already paid, paste the 0x hash below.");
    } finally {
      setPaying(false);
    }
  }

  async function verifyShopClaim(claim: { chain: "sol" | "eth"; tx: string; payer: string }) {
    if (!secrets) {
      setNote("Open the account first.");
      return;
    }
    const clean = title.trim();
    if (!clean) {
      setNote("Name the shop first before verifying your TX hash.");
      return;
    }
    setPaying(true);
    setNote("Checking confirmed transaction on chain…");
    try {
      if (claim.chain === "sol") {
        await proveSol(claim.tx, claim.payer, SHOP_LAMPORTS);
        sessionStorage.removeItem("tomato.shop.draft");
        await finishPaid({ chain: "sol", tx: claim.tx, payer: claim.payer || "external" }, clean);
      } else {
        const quote = await threadQuote();
        const wei = shopQuoteWei(quote.ethWei);
        await proveEth(claim.tx, claim.payer, (wei * 90n) / 100n);
        sessionStorage.removeItem("tomato.shop.draft");
        await finishPaid({ chain: "eth", tx: claim.tx, payer: claim.payer || "external", wei: wei.toString() }, clean);
      }
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Could not verify that transaction on chain.");
    } finally {
      setPaying(false);
    }
  }

  function addItem(imageOverride?: ShopItem["image"], digitalOverride?: ShopItem["digital"]) {
    if (!secrets || !shop) return;
    if (shop.items.length >= 15) {
      setNote("A marketplace holds 15 items.");
      return;
    }
    const image = imageOverride ?? pendingImage;
    const digital = kind === "digital" ? digitalOverride ?? pendingDigital : undefined;
    const item: ShopItem = {
      id: Math.random().toString(16).slice(2, 8),
      name: itemName.trim(),
      kind,
      price: price.trim(),
      unit,
      image,
      address: kind === "physical" ? address.trim() : undefined,
      digital,
    };
    if (!item.name || !item.price) {
      setNote("Name the item and set a price.");
      return;
    }
    saveShop(secrets.mnemonic, secrets.keyring, { ...shop, items: [...shop.items, item] });
    reload();
    setItemName("");
    setPrice("");
    setAddress("");
    setPendingImage(undefined);
    setPendingDigital(undefined);
    setNote(`Added ${item.name}.`);
  }

  async function completeCheckout(via: "local" | "external") {
    if (!selectedShop || !selectedItem) return;
    const recipient = checkoutRecipient.trim();
    if (!recipient) {
      setNote("Enter the seller's wallet address to complete checkout.");
      return;
    }
    setCheckoutBusy(true);
    setNote("");
    try {
      let tx = "";
      if (selectedItem.unit === "SOL") {
        const lamports = amountUnits(selectedItem.price, 9);
        if (!lamports || lamports <= 0n) throw new Error("Invalid SOL item price.");
        if (via === "local") {
          if (!secrets || !sol) throw new Error("Add a Solana wallet on this phone or pay via Phantom.");
          tx = await transferSolana(secrets.mnemonic, secrets.keyring, sol, recipient, lamports);
        } else {
          tx = await phantomSend(readLinked().phantom ?? "", recipient, lamports);
          if (!tx) {
            setNote("Phantom opened to complete the order.");
            return;
          }
        }
      } else {
        const wei = amountUnits(selectedItem.price, 18);
        if (!wei || wei <= 0n) throw new Error("Invalid ETH item price.");
        if (via === "local") {
          if (!secrets || !ethWallet) throw new Error("Add an Ethereum wallet on this phone or pay via MetaMask.");
          const res = await sendToAddress("eth", recipient, selectedItem.price, ethWallet.address);
          tx = res.match(/Hash (0x[0-9a-fA-F]{64})/)?.[1] ?? res;
        } else {
          tx = await metaMaskSend(readLinked().metamask ?? "", recipient, wei);
        }
      }
      const order: BuyerOrder = {
        id: `ord-${Math.random().toString(16).slice(2, 10)}`,
        shopId: selectedShop.id,
        shopTitle: selectedShop.title,
        host: selectedShop.host,
        itemId: selectedItem.id,
        itemName: selectedItem.name,
        kind: selectedItem.kind,
        price: selectedItem.price,
        unit: selectedItem.unit,
        recipient,
        deliveryNote: selectedItem.kind === "physical" ? deliveryNote.trim() || undefined : undefined,
        tx,
        at: Date.now(),
      };
      setOrders(recordOrder(order));
      setConfirmedOrder(order);
      setSelectedItem(null);
      setDeliveryNote("");
      setNote("Order confirmed and payment broadcast.");
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Checkout did not complete.");
    } finally {
      setCheckoutBusy(false);
    }
  }

  return (
    <div className="grid gap-3">
      {pauseMessage ? (
        <Card className="border border-danger-line bg-raised">
          <p className="text-sm font-medium text-fg">Marketplace relay paused</p>
          <p className="mt-1 text-xs text-muted">{pauseMessage}</p>
        </Card>
      ) : null}
      <Card>
        <h1 className="text-xl text-fg">Marketplace</h1>
        <p className="mt-1 text-sm text-muted">
          A shop is a seeded form, not a page you write. It lists at most 15 items. Pictures stay encrypted in your container. Opening one costs 0.1 SOL, or {eth || "the live ETH equivalent"}. The wallet on this phone pays first.
        </p>
      </Card>
      <Card>
        <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Shop name" className="min-h-11 w-full rounded-full border border-line bg-bg px-3 text-sm text-fg" />
        <div className="mt-4 border-t border-line pt-3">
          <p className="text-xs uppercase tracking-wide text-muted">Invoice</p>
          <div className="mt-2 flex items-baseline justify-between gap-3">
            <span className="text-sm text-fg">Marketplace, 15 items</span>
            <span className="text-sm text-fg">{isExempt ? "Exempt (full node)" : "0.1 SOL"}</span>
          </div>
          <p className="mt-1 text-right text-xs text-muted">
            {paidDisabled ? "Paid submission disabled while legacy clearnet relay is paused." : eth ? `or ${eth} ETH, the same value today` : "or the same value in ETH"}
          </p>
          <p className="mt-3 text-center text-sm text-fg">{paidDisabled ? "On-chain fee submission paused" : "Pay now"}</p>
          <div className="mt-2 flex gap-2">
            <PayChoice label="Flying Tomato" mark={<TomatoMark />} disabled={paying || paidDisabled} onClick={() => void openShop()} />
            <PayChoice label="Phantom" mark={<PhantomIcon bare />} disabled={paying || paidDisabled} onClick={() => void payShopWithPhantom()} />
            <PayChoice label="MetaMask" mark={<MetaMaskIcon bare />} disabled={paying || paidDisabled} onClick={() => void payShopWithMetaMask()} />
          </div>
          {!paidDisabled ? (
            <VerifyTxClaim
              busy={paying}
              defaultPayerSol={linked.phantom ?? ""}
              defaultPayerEth={linked.metamask ?? ""}
              onVerify={verifyShopClaim}
            />
          ) : null}
        </div>
        {note ? <p className="mt-3 text-center text-sm text-muted">{note}</p> : null}
      </Card>
      {offer && secrets ? (
        <BackupOffer
          title="Payment received"
          body="The network address received the fee. Your encrypted container is ready. It holds this shop. Download it now, or skip."
          onDownload={() => {
            download("container.json", exportContainer(secrets.mnemonic, secrets.keyring));
            setOffer(false);
            setNote("Backup saved. You are responsible for keeping that file.");
          }}
          onSkip={() => {
            setOffer(false);
            setNote("Skipped. You are responsible for downloading a backup later.");
          }}
        />
      ) : null}
      {shops.map((item) => (
        <Card key={item.id}>
          <button type="button" className="w-full text-left" onClick={() => setCurrent(item.id)}>
            <p className="text-lg text-fg">{item.title}</p>
            <p className="break-all text-xs text-muted">
              {item.items.length} of 15 · {seeding === item.id ? "seeding" : "down"} · {item.child.slice(0, 16)}…
            </p>
          </button>
          <div className="mt-2 flex justify-center">
            <Button variant="quiet" onClick={() => setSeeding(seeding === item.id ? null : item.id)}>
              {seeding === item.id ? "Take it down" : "Seed it"}
            </Button>
          </div>
        </Card>
      ))}
      {shop ? (
        <Card>
          <h2 className="text-lg text-fg">{shop.title}</h2>
          <div className="mt-2 grid gap-2">
            {shop.items.map((item) => (
              <div key={item.id} className="rounded-xl border border-line p-2">
                <p className="text-sm text-fg">
                  {item.name} · {item.price} {item.unit} · {item.kind}
                </p>
                {item.digital ? (
                  <p className="text-xs text-muted">Digital file: {item.digital.name} ({item.digital.mime})</p>
                ) : null}
                {item.image ? <img src={`data:${item.image.mime};base64,${item.image.body}`} alt="" className="mt-1 max-h-32 rounded-xl" /> : null}
              </div>
            ))}
          </div>
          <input value={itemName} onChange={(event) => setItemName(event.target.value)} placeholder="Item" className="mt-3 min-h-11 w-full rounded-full border border-line bg-bg px-3 text-sm text-fg" />
          <input value={price} onChange={(event) => setPrice(event.target.value)} placeholder="Price" className="mt-2 min-h-11 w-full rounded-full border border-line bg-bg px-3 text-sm text-fg" />
          {kind === "physical" ? (
            <input value={address} onChange={(event) => setAddress(event.target.value)} placeholder="Delivery address, kept in the container" className="mt-2 min-h-11 w-full rounded-full border border-line bg-bg px-3 text-sm text-fg" />
          ) : (
            <div className="mt-2 grid gap-1">
              <label className="grid min-h-11 cursor-pointer place-items-center rounded-full border border-line px-3 text-xs text-fg">
                {pendingDigital ? `Digital file: ${pendingDigital.name}` : "Attach digital file (max 2.8 MB, no video)"}
                <input
                  type="file"
                  className="sr-only"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (!file) return;
                    if (!digitalOk(file.type || "application/octet-stream", file.size)) {
                      setNote("Digital files must be 2.8 MB or smaller, and video/* files are not allowed.");
                      return;
                    }
                    const reader = new FileReader();
                    reader.onload = () => {
                      const raw = String(reader.result ?? "");
                      setPendingDigital({
                        name: file.name.slice(0, 80),
                        mime: file.type || "application/octet-stream",
                        body: raw.slice(raw.indexOf(",") + 1),
                      });
                      setNote(`Attached ${file.name}.`);
                    };
                    reader.readAsDataURL(file);
                  }}
                />
              </label>
            </div>
          )}
          <div className="mt-2 flex flex-wrap justify-center gap-2">
            <Button variant={kind === "physical" ? "primary" : "quiet"} onClick={() => setKind("physical")}>Physical</Button>
            <Button variant={kind === "digital" ? "primary" : "quiet"} onClick={() => setKind("digital")}>Digital</Button>
            <Button variant={unit === "SOL" ? "primary" : "quiet"} onClick={() => setUnit("SOL")}>SOL</Button>
            <Button variant={unit === "ETH" ? "primary" : "quiet"} onClick={() => setUnit("ETH")}>ETH</Button>
          </div>
          <div className="mt-2 flex flex-wrap justify-center gap-2">
            <Button onClick={() => addItem()}>Add item</Button>
            <label className="grid min-h-11 cursor-pointer place-items-center rounded-full border border-line px-3 text-xs text-fg">
              {pendingImage ? "Picture attached" : "Picture"}
              <input
                type="file"
                accept="image/jpeg,image/png,image/gif,image/webp,image/bmp,image/avif"
                className="sr-only"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (!file || !imageOk(file.type, file.size)) {
                    setNote("Use an image under 2 MB. No video.");
                    return;
                  }
                  const reader = new FileReader();
                  reader.onload = () => {
                    const raw = String(reader.result ?? "");
                    const img = { mime: file.type, body: raw.slice(raw.indexOf(",") + 1) };
                    if (kind === "digital") {
                      setPendingImage(img);
                      setNote("Picture attached. Tap Add item when ready.");
                    } else {
                      addItem(img);
                    }
                  };
                  reader.readAsDataURL(file);
                }}
              />
            </label>
          </div>
        </Card>
      ) : null}
      <Card>
        <h2 className="text-lg text-fg">Find a shop</h2>
        <div className="mt-2 flex gap-2">
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="@username" className="min-h-11 min-w-0 flex-1 rounded-full border border-line bg-bg px-3 text-sm text-fg" />
          <Button
            onClick={() =>
              void findShops(query)
                .then((rows) => {
                  setFound(rows);
                  setSelectedShop(null);
                  setSelectedItem(null);
                  if (rows.length === 0) setNote("No verified shops matched that search.");
                })
                .catch(() => setNote("The directory did not answer."))
            }
          >
            Search
          </Button>
        </div>
        {found.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              setSelectedShop(item);
              setSelectedItem(null);
              setConfirmedOrder(null);
            }}
            className="mt-2 block w-full rounded-xl border border-line p-2 text-left"
          >
            <p className="text-sm text-fg">
              @{item.host} · {item.title} · {item.items.length} items
            </p>
            <p className="text-xs text-muted">Verified signature · Proof {item.proof.chain.toUpperCase()} {item.proof.tx.slice(0, 12)}…</p>
          </button>
        ))}
        {selectedShop ? (
          <div className="mt-3 rounded-2xl border border-line bg-bg p-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-base text-fg">{selectedShop.title}</p>
                <p className="text-xs text-muted">Seller @{selectedShop.host} · Verified shop signature</p>
              </div>
              <Button variant="quiet" onClick={() => { setSelectedShop(null); setSelectedItem(null); }}>
                Close
              </Button>
            </div>
            <div className="mt-2 grid gap-2">
              {selectedShop.items.length === 0 ? (
                <p className="text-xs text-muted">This shop has not listed any items yet.</p>
              ) : (
                selectedShop.items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setSelectedItem(item);
                      setCheckoutRecipient(sellerAddressFor(selectedShop.host, item.unit));
                      setDeliveryNote("");
                      setConfirmedOrder(null);
                    }}
                    className="flex items-center justify-between rounded-xl border border-line px-3 py-2 text-left"
                  >
                    <span className="text-sm text-fg">{item.name} ({item.kind})</span>
                    <span className="text-sm text-fg">{item.price} {item.unit}</span>
                  </button>
                ))
              )}
            </div>
          </div>
        ) : null}
        {selectedShop && selectedItem ? (
          <div className="mt-3 rounded-2xl border border-line bg-raised p-3">
            <h3 className="text-base text-fg">Checkout · {selectedItem.name}</h3>
            <p className="mt-1 text-xs text-muted">
              Seller: @{selectedShop.host} · Type: {selectedItem.kind} · Total: {selectedItem.price} {selectedItem.unit}
            </p>
            <input
              value={checkoutRecipient}
              onChange={(event) => setCheckoutRecipient(event.target.value.trim())}
              spellCheck={false}
              placeholder={`Seller ${selectedItem.unit} payout address`}
              className="mt-2 min-h-11 w-full rounded-full border border-line bg-bg px-3 text-xs text-fg"
            />
            {selectedItem.kind === "physical" ? (
              <input
                value={deliveryNote}
                onChange={(event) => setDeliveryNote(event.target.value)}
                placeholder="Delivery note (saved locally with your order receipt)"
                className="mt-2 min-h-11 w-full rounded-full border border-line bg-bg px-3 text-xs text-fg"
              />
            ) : null}
            <div className="mt-3 flex flex-wrap justify-center gap-2">
              <Button disabled={checkoutBusy || !checkoutRecipient.trim()} onClick={() => void completeCheckout("local")}>
                {checkoutBusy ? "Confirming…" : `Confirm & Pay (${selectedItem.price} ${selectedItem.unit})`}
              </Button>
              <Button variant="quiet" disabled={checkoutBusy || !checkoutRecipient.trim()} onClick={() => void completeCheckout("external")}>
                Pay with {selectedItem.unit === "SOL" ? "Phantom" : "MetaMask"}
              </Button>
              <Button variant="quiet" onClick={() => setSelectedItem(null)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : null}
        {confirmedOrder ? (
          <div className="mt-3 rounded-2xl border border-line bg-raised p-3">
            <p className="text-sm font-medium text-fg">Order Confirmed · {confirmedOrder.id}</p>
            <p className="mt-1 text-xs text-muted">
              {confirmedOrder.itemName} from @{confirmedOrder.host} · {confirmedOrder.price} {confirmedOrder.unit}
            </p>
            <p className="mt-1 break-all font-mono text-[11px] text-muted">TX: {confirmedOrder.tx}</p>
          </div>
        ) : null}
        {orders.length > 0 ? (
          <div className="mt-3 border-t border-line pt-2">
            <p className="text-xs uppercase tracking-wide text-muted">Recent orders</p>
            {orders.slice(0, 5).map((ord) => (
              <p key={ord.id} className="mt-1 break-all text-xs text-muted">
                {ord.itemName} · {ord.price} {ord.unit} · @{ord.host} · {ord.tx.slice(0, 14)}…
              </p>
            ))}
          </div>
        ) : null}
      </Card>
      <Card>
        <h2 className="text-lg text-fg">Three-part backup</h2>
        <p className="mt-1 text-sm text-muted">Restore needs the recovery phrase, wallet.dat with the payment proof, and this container. One file alone restores nothing.</p>
        <div className="mt-3 flex flex-wrap justify-center gap-2">
          <Button variant="quiet" disabled={!secrets} onClick={() => secrets && download("container.json", exportContainer(secrets.mnemonic, secrets.keyring))}>
            Download container
          </Button>
          <Button
            variant="quiet"
            onClick={() => {
              try {
                armLocalVault();
                download("wallet.dat", exportWalletDat());
              } catch (err) {
                setNote(err instanceof Error ? err.message : "Could not download wallet.dat.");
              }
            }}
          >
            Download wallet.dat
          </Button>
        </div>
        <input
          type="file"
          accept="application/json,.dat,.json"
          className="mt-3 block w-full text-xs text-muted"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void file.text().then((text) => (file.name.includes("container") ? setContainerFile(text) : setWalletFile(text)));
          }}
        />
        <input
          type="file"
          accept="application/json,.dat,.json"
          className="mt-2 block w-full text-xs text-muted"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void file.text().then((text) => (text.includes("FLYING-TOMATO-CONTAINER") ? setContainerFile(text) : setWalletFile(text)));
          }}
        />
        <div className="mt-3 flex justify-center">
          <Button
            disabled={!secrets || !walletFile || !containerFile}
            onClick={() => {
              if (!secrets) return;
              try {
                const history = openWalletDat(secrets.mnemonic, secrets.keyring, walletFile);
                restoreContainer(secrets.mnemonic, secrets.keyring, containerFile, history.proofs ?? []);
                reload();
                setNote("Restored. The phrase, the wallet file, and the container all matched.");
              } catch (err) {
                setNote(err instanceof Error ? err.message : "The restore was refused.");
              }
            }}
          >
            Restore
          </Button>
        </div>
      </Card>
    </div>
  );
}
