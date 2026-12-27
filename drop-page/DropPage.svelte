<!-- Behind a link from create_drop_link: its user adds files here, and Claude publishes them. It only sends. -->
<script>
  import { Button, LoadingBar, PropertyList, announce } from "./service-dark";
  import { call } from "../.platform/client";
  import { sizeOf, sendAhead } from "./send.js";

  let { drop } = $props();

  const AT_ONCE = 3;

  // "loading", "signed-out", "refused" or "open"
  let stage = $state("loading");
  let refusal = $state("");
  let link = $state();
  let earlier = $state(0);
  let files = $state([]);
  let picker = $state();

  const sending = $derived(files.some((file) => file.status === "waiting" || file.status === "sending"));
  const added = $derived(earlier + files.filter((file) => file.status === "added").length);
  const failed = $derived(files.filter((file) => file.status === "failed"));
  const shown = { waiting: () => "Waiting", sending: (file) => `Sending, ${Math.floor(file.sent * 100)}%`, added: () => "Added", failed: () => "Not added" };
  const rows = $derived(files.map((file) => ({ key: file.name, hint: sizeOf(file.size), value: shown[file.status](file) })));

  async function open() {
    try {
      link = await call("open_drop", { drop });
      earlier = link.added;
      stage = "open";
    } catch (error) {
      stage = error.status === 401 ? "signed-out" : "refused";
      refusal = error.status === 404 ? error.message : "This page could not be opened. Try again in a moment.";
    }
  }
  open();

  // Two files of one name would look like one here, and to Claude.
  function nameFor(name) {
    const taken = new Set(files.filter((file) => file.status !== "failed").map((file) => file.name));
    const dot = name.lastIndexOf(".") > 0 ? name.lastIndexOf(".") : name.length;
    let free = name;
    for (let n = 2; taken.has(free); n++) free = `${name.slice(0, dot)} (${n})${name.slice(dot)}`;
    return free;
  }

  function add(chosen) {
    if (stage !== "open") return;
    for (const original of chosen) {
      const name = nameFor(original.name);
      files = files.filter((file) => file.name !== name);
      const tooBig = original.size > link.max_bytes;
      files.push({
        name,
        size: original.size,
        sent: 0,
        status: tooBig ? "failed" : "waiting",
        error: tooBig ? `It is ${sizeOf(original.size)} and the most this site takes is ${sizeOf(link.max_bytes)}.` : "",
        original: name === original.name ? original : new File([original], name, { type: original.type }),
      });
    }
    for (let n = 0; n < AT_ONCE; n++) sendNext();
  }

  async function sendNext() {
    if (files.filter((file) => file.status === "sending").length >= AT_ONCE) return;
    const file = files.find((file) => file.status === "waiting");
    if (!file) return;
    file.status = "sending";
    try {
      const { upload, type } = await sendAhead(file.original, (sent) => (file.sent = sent));
      await call("record_dropped_file", { drop, upload, name: file.name, type, bytes: file.size });
      file.status = "added";
    } catch (error) {
      file.status = "failed";
      file.error = error.message;
    }
    if (!sending) announce(failed.length ? `${failed.length} not added` : "All files added");
    sendNext();
  }

  function dropped(event) {
    event.preventDefault();
    add(event.dataTransfer?.files ?? []);
  }

  function picked() {
    add(picker.files);
    picker.value = "";
  }

  function signIn() {
    location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
  }
</script>

<svelte:window
  ondragover={(event) => event.preventDefault()}
  ondrop={dropped}
  onbeforeunload={(event) => sending && event.preventDefault()}
/>

<LoadingBar active={stage === "loading" || sending} label={sending ? "Sending files" : "Loading page"} />

<main>
  <section class="sd-panel">
    <div class="sd-stack">
      {#if stage === "signed-out"}
        <h1 class="title">Sign in to add your files</h1>
        <p class="body">Use the account you connected to Claude. You come straight back here.</p>
        <Button variant="primary" onclick={signIn}>Sign in</Button>
      {:else if stage === "refused"}
        <h1 class="title">This link is not open</h1>
        <p class="body">{refusal}</p>
      {:else if stage === "open"}
        <h1 class="title">Add your files</h1>
        <p class="body">{link.purpose}</p>
        <p class="body">Choose them, or drop them anywhere on this page. Each can be up to {sizeOf(link.max_bytes)}.</p>
        <input bind:this={picker} type="file" multiple hidden onchange={picked} />
        <Button variant={added && !sending ? "secondary" : "primary"} icon="plus" onclick={() => picker.click()}>Choose files</Button>
        {#each failed as file (file.name)}
          <p class="sd-field-error"><strong>{file.name}</strong> was not added. {file.error}</p>
        {/each}
        {#if sending}
          <p class="body">Keep this page open until every file is added.</p>
        {:else if added}
          <p class="body">
            <strong>{added === 1 ? "1 file is" : `${added} files are`} ready.</strong> Go back to Claude and say so within the hour.
            Nothing is on your site until Claude publishes it.
          </p>
        {/if}
      {/if}
    </div>
  </section>
  {#if rows.length}<PropertyList {rows} />{/if}
</main>

<style>
  :global(body) {
    margin: 0;
    background: var(--bg-000);
    color: var(--ink-100);
  }
  main {
    box-sizing: border-box;
    display: grid;
    gap: var(--space-6);
    max-width: 560px;
    margin: 0 auto;
    padding: var(--space-12) var(--space-4);
  }
  h1,
  p {
    margin: 0;
  }
</style>
