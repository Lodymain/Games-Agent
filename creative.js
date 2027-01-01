(() => {
  const byId = (id) => document.getElementById(id);
  const meshInput = byId("mesh-input");
  const meshCanvas = byId("mesh-canvas");
  const spriteCanvas = byId("sprite-canvas");
  if (!meshInput || !meshCanvas || !spriteCanvas) return;

  const meshOperation = byId("mesh-operation");
  const meshRun = byId("mesh-run");
  const meshDownload = byId("mesh-download");
  const meshStatus = byId("mesh-status");
  const meshOutput = byId("mesh-output");
  const spriteWidth = byId("sprite-width");
  const spriteHeight = byId("sprite-height");
  const spriteColor = byId("sprite-color");
  const spriteRun = byId("sprite-run");
  const spriteClear = byId("sprite-clear");
  const spriteDownload = byId("sprite-download");
  const spriteStatus = byId("sprite-status");
  const spriteOutput = byId("sprite-output");
  const spritePreview = byId("sprite-preview");

  let currentMesh = null;
  let rotation = { x: -0.35, y: 0.65 };
  let draggingMesh = false;
  let lastPointer = { x: 0, y: 0 };
  let sprite = { width: 12, height: 12, pixels: new Uint8ClampedArray(12 * 12 * 4) };
  let painting = false;
  let spriteObjectUrl = null;

  async function request(path, body) {
    const response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error?.message || "The request failed.");
    return data;
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes)) return "—";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function setDownload(link, url, label) {
    if (!url) {
      link.classList.add("disabled");
      link.setAttribute("aria-disabled", "true");
      link.removeAttribute("href");
      return;
    }
    link.href = `${url}?download=1`;
    link.classList.remove("disabled");
    link.setAttribute("aria-disabled", "false");
    link.textContent = `${label} ↓`;
  }

  function parseMesh() {
    const value = JSON.parse(meshInput.value);
    if (!value || !Array.isArray(value.vertices) || !Array.isArray(value.faces)) {
      throw new Error("Mesh JSON needs vertices and faces arrays.");
    }
    return value;
  }

  function rotatedVertices(mesh) {
    const cosX = Math.cos(rotation.x);
    const sinX = Math.sin(rotation.x);
    const cosY = Math.cos(rotation.y);
    const sinY = Math.sin(rotation.y);
    return mesh.vertices.map((vertex) => {
      const [x, y, z] = vertex.map(Number);
      const x1 = x * cosY + z * sinY;
      const z1 = -x * sinY + z * cosY;
      const y1 = y * cosX - z1 * sinX;
      return [x1, y1];
    });
  }

  function drawMesh(mesh) {
    const context = meshCanvas.getContext("2d");
    const width = meshCanvas.width;
    const height = meshCanvas.height;
    context.clearRect(0, 0, width, height);
    context.fillStyle = "rgba(8, 12, 22, 0.42)";
    context.fillRect(0, 0, width, height);
    if (!mesh?.vertices?.length || !mesh?.faces?.length) return;

    const points = rotatedVertices(mesh);
    const xs = points.map((point) => point[0]);
    const ys = points.map((point) => point[1]);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const scale = Math.min(
      (width - 72) / Math.max(maxX - minX, 0.001),
      (height - 56) / Math.max(maxY - minY, 0.001),
    );
    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    const screen = points.map(([x, y]) => [
      width / 2 + (x - centerX) * scale,
      height / 2 - (y - centerY) * scale,
    ]);
    const edges = new Set();
    for (const face of mesh.faces) {
      for (let index = 0; index < face.length; index += 1) {
        const a = face[index];
        const b = face[(index + 1) % face.length];
        edges.add([Math.min(a, b), Math.max(a, b)].join(":"));
      }
    }
    context.lineWidth = 1.5;
    context.strokeStyle = "#9b8cff";
    for (const edge of edges) {
      const [a, b] = edge.split(":").map(Number);
      if (!screen[a] || !screen[b]) continue;
      context.beginPath();
      context.moveTo(...screen[a]);
      context.lineTo(...screen[b]);
      context.stroke();
    }
    context.fillStyle = "#b5f36a";
    for (const point of screen) {
      context.beginPath();
      context.arc(point[0], point[1], 3, 0, Math.PI * 2);
      context.fill();
    }
  }

  function showMeshError(error) {
    meshStatus.textContent = error.message;
    meshStatus.className = "artifact-status error";
  }

  async function runMesh() {
    meshRun.disabled = true;
    meshStatus.className = "artifact-status";
    meshStatus.textContent = "Running mesh tool…";
    try {
      const operation = meshOperation.value;
      const input = parseMesh();
      const body = operation === "create"
        ? { operation, ...input }
        : { operation, mesh: input };
      const data = await request("/api/mesh", body);
      currentMesh = data.mesh || input;
      drawMesh(currentMesh);
      setDownload(meshDownload, data.url, data.format ? `Download ${data.format.toUpperCase()}` : "Download artifact");
      meshStatus.textContent = data.stats
        ? `${data.stats.vertexCount} vertices · ${data.stats.triangleCount} triangles`
        : "Mesh tool completed.";
      meshStatus.className = "artifact-status success";
      meshOutput.textContent = data.text || JSON.stringify({
        ...(data.stats ? { stats: data.stats } : {}),
        ...(data.format ? { format: data.format, bytes: data.bytes, url: data.url } : {}),
        ...(data.mesh ? { mesh: data.mesh } : {}),
      }, null, 2);
    } catch (error) {
      showMeshError(error);
    } finally {
      meshRun.disabled = false;
    }
  }

  function hexToRgba(hex) {
    const value = hex.replace("#", "");
    return [
      parseInt(value.slice(0, 2), 16),
      parseInt(value.slice(2, 4), 16),
      parseInt(value.slice(4, 6), 16),
      255,
    ];
  }

  function pixelHex(offset) {
    const channels = Array.from(sprite.pixels.slice(offset, offset + 4));
    return `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
  }

  function drawSprite() {
    const context = spriteCanvas.getContext("2d");
    const image = context.createImageData(sprite.width, sprite.height);
    image.data.set(sprite.pixels);
    context.putImageData(image, 0, 0);
    if (sprite.width <= 32 && sprite.height <= 32) {
      context.strokeStyle = "rgba(255, 255, 255, 0.13)";
      context.lineWidth = 0.05;
      context.beginPath();
      for (let x = 1; x < sprite.width; x += 1) {
        context.moveTo(x, 0);
        context.lineTo(x, sprite.height);
      }
      for (let y = 1; y < sprite.height; y += 1) {
        context.moveTo(0, y);
        context.lineTo(sprite.width, y);
      }
      context.stroke();
    }
  }

  function resizeSprite() {
    const width = Math.max(1, Math.min(64, Number.parseInt(spriteWidth.value, 10) || 12));
    const height = Math.max(1, Math.min(64, Number.parseInt(spriteHeight.value, 10) || 12));
    spriteWidth.value = String(width);
    spriteHeight.value = String(height);
    sprite = { width, height, pixels: new Uint8ClampedArray(width * height * 4) };
    spriteCanvas.width = width;
    spriteCanvas.height = height;
    spriteCanvas.style.aspectRatio = `${width} / ${height}`;
    spritePreview.hidden = true;
    setDownload(spriteDownload, null);
    drawSprite();
  }

  function paintSprite(event) {
    const bounds = spriteCanvas.getBoundingClientRect();
    const x = Math.floor(((event.clientX - bounds.left) / bounds.width) * sprite.width);
    const y = Math.floor(((event.clientY - bounds.top) / bounds.height) * sprite.height);
    if (x < 0 || y < 0 || x >= sprite.width || y >= sprite.height) return;
    sprite.pixels.set(hexToRgba(spriteColor.value), (y * sprite.width + x) * 4);
    drawSprite();
  }

  async function generateSprite() {
    spriteRun.disabled = true;
    spriteStatus.className = "artifact-status";
    spriteStatus.textContent = "Encoding PNG…";
    try {
      const rows = [];
      for (let y = 0; y < sprite.height; y += 1) {
        const row = [];
        for (let x = 0; x < sprite.width; x += 1) {
          row.push(pixelHex((y * sprite.width + x) * 4));
        }
        rows.push(row);
      }
      const data = await request("/api/sprite", {
        width: sprite.width,
        height: sprite.height,
        pixels: rows,
      });
      const artifactResponse = await fetch(data.url);
      if (!artifactResponse.ok) throw new Error("The PNG artifact could not be loaded.");
      const blob = await artifactResponse.blob();
      if (spriteObjectUrl) URL.revokeObjectURL(spriteObjectUrl);
      spriteObjectUrl = URL.createObjectURL(blob);
      spritePreview.src = spriteObjectUrl;
      spritePreview.hidden = false;
      setDownload(spriteDownload, data.url, "Download PNG");
      spriteStatus.textContent = `${data.metadata.width} × ${data.metadata.height} · ${formatBytes(data.bytes)}`;
      spriteStatus.className = "artifact-status success";
      spriteOutput.textContent = JSON.stringify({
        format: data.format,
        bytes: data.bytes,
        metadata: data.metadata,
        url: data.url,
      }, null, 2);
    } catch (error) {
      spriteStatus.textContent = error.message;
      spriteStatus.className = "artifact-status error";
    } finally {
      spriteRun.disabled = false;
    }
  }

  meshRun.addEventListener("click", runMesh);
  meshInput.addEventListener("input", () => {
    try {
      currentMesh = parseMesh();
      drawMesh(currentMesh);
      meshStatus.textContent = "Preview updated from the edited JSON.";
      meshStatus.className = "artifact-status";
    } catch (error) {
      showMeshError(error);
    }
  });
  meshCanvas.addEventListener("pointerdown", (event) => {
    draggingMesh = true;
    lastPointer = { x: event.clientX, y: event.clientY };
    meshCanvas.setPointerCapture(event.pointerId);
  });
  meshCanvas.addEventListener("pointermove", (event) => {
    if (!draggingMesh) return;
    rotation.y += (event.clientX - lastPointer.x) * 0.01;
    rotation.x += (event.clientY - lastPointer.y) * 0.01;
    lastPointer = { x: event.clientX, y: event.clientY };
    try {
      currentMesh = parseMesh();
      drawMesh(currentMesh);
    } catch {
      // Keep the last valid preview while the JSON is being edited.
    }
  });
  meshCanvas.addEventListener("pointerup", () => { draggingMesh = false; });
  meshCanvas.addEventListener("pointercancel", () => { draggingMesh = false; });

  spriteWidth.addEventListener("change", resizeSprite);
  spriteHeight.addEventListener("change", resizeSprite);
  spriteCanvas.addEventListener("pointerdown", (event) => {
    painting = true;
    spriteCanvas.setPointerCapture(event.pointerId);
    paintSprite(event);
  });
  spriteCanvas.addEventListener("pointermove", (event) => {
    if (painting) paintSprite(event);
  });
  spriteCanvas.addEventListener("pointerup", () => { painting = false; });
  spriteCanvas.addEventListener("pointercancel", () => { painting = false; });
  spriteClear.addEventListener("click", () => {
    sprite.pixels.fill(0);
    spritePreview.hidden = true;
    setDownload(spriteDownload, null);
    drawSprite();
    spriteStatus.textContent = "Canvas cleared.";
    spriteStatus.className = "artifact-status";
  });
  spriteRun.addEventListener("click", generateSprite);

  try {
    currentMesh = parseMesh();
    drawMesh(currentMesh);
  } catch (error) {
    showMeshError(error);
  }
  resizeSprite();
})();
