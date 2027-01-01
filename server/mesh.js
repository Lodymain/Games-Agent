function toVector(value, label) {
  const vector = Array.isArray(value)
    ? value
    : value && typeof value === "object"
      ? [value.x, value.y, value.z]
      : null;
  if (!vector || vector.length !== 3 || vector.some((component) => !Number.isFinite(Number(component)))) {
    throw new Error(`${label} must contain three finite numbers.`);
  }
  return vector.map(Number);
}

function normalize(vector) {
  const length = Math.hypot(...vector);
  return length ? vector.map((component) => component / length) : [0, 0, 0];
}

export function normalizeMesh(input) {
  if (!input || !Array.isArray(input.vertices) || !Array.isArray(input.faces)) {
    throw new Error("A mesh needs vertices and faces arrays.");
  }
  if (input.vertices.length < 3) throw new Error("A mesh needs at least three vertices.");
  if (!input.faces.length) throw new Error("A mesh needs at least one face.");

  const vertices = input.vertices.map((vertex, index) =>
    toVector(vertex, `Vertex ${index}`),
  );
  const faces = input.faces.map((face, index) => {
    const indices = Array.isArray(face) ? face : face?.vertices;
    if (!Array.isArray(indices) || indices.length < 3) {
      throw new Error(`Face ${index} needs at least three indices.`);
    }
    if (indices.some((value) => !Number.isInteger(value) || value < 0 || value >= vertices.length)) {
      throw new Error(`Face ${index} contains an invalid vertex index.`);
    }
    return [...indices];
  });

  return {
    vertices,
    faces,
    ...(Array.isArray(input.uvs) ? { uvs: input.uvs.map((uv) => uv.map(Number)) } : {}),
  };
}

export function createMesh(vertices, faces) {
  return normalizeMesh({ vertices, faces });
}

export function createGridMesh(points, rows, columns) {
  if (!Number.isInteger(rows) || !Number.isInteger(columns) || rows < 2 || columns < 2) {
    throw new Error("Grid rows and columns must be integers greater than one.");
  }
  if (!Array.isArray(points) || points.length !== rows * columns) {
    throw new Error("Grid points must contain rows × columns vertices.");
  }
  const vertices = points.map((point, index) => toVector(point, `Grid point ${index}`));
  const faces = [];
  for (let row = 0; row < rows - 1; row += 1) {
    for (let column = 0; column < columns - 1; column += 1) {
      const topLeft = row * columns + column;
      const topRight = topLeft + 1;
      const bottomLeft = topLeft + columns;
      const bottomRight = bottomLeft + 1;
      faces.push([topLeft, topRight, bottomRight, bottomLeft]);
    }
  }
  return { vertices, faces };
}

export function createParametricGrid(rows, columns, pointFunction) {
  if (typeof pointFunction !== "function") throw new Error("A point function is required.");
  const points = [];
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const u = columns === 1 ? 0 : column / (columns - 1);
      const v = rows === 1 ? 0 : row / (rows - 1);
      points.push(pointFunction(u, v));
    }
  }
  return createGridMesh(points, rows, columns);
}

export function computeFaceNormal(vertices, face) {
  let x = 0;
  let y = 0;
  let z = 0;
  for (let index = 0; index < face.length; index += 1) {
    const current = vertices[face[index]];
    const next = vertices[face[(index + 1) % face.length]];
    x += (current[1] - next[1]) * (current[2] + next[2]);
    y += (current[2] - next[2]) * (current[0] + next[0]);
    z += (current[0] - next[0]) * (current[1] + next[1]);
  }
  return normalize([x, y, z]);
}

export function computeVertexNormals(mesh) {
  const normals = mesh.vertices.map(() => [0, 0, 0]);
  for (const face of mesh.faces) {
    const normal = computeFaceNormal(mesh.vertices, face);
    for (const index of face) {
      normals[index][0] += normal[0];
      normals[index][1] += normal[1];
      normals[index][2] += normal[2];
    }
  }
  return normals.map(normalize);
}

export function triangulateMesh(mesh) {
  const triangles = [];
  for (const face of mesh.faces) {
    for (let index = 1; index < face.length - 1; index += 1) {
      triangles.push([face[0], face[index], face[index + 1]]);
    }
  }
  return triangles;
}

export function transformMesh(mesh, options = {}) {
  mesh = normalizeMesh(mesh);
  const uniformScale = typeof options.scale === "number" ? options.scale : null;
  if (uniformScale !== null && !Number.isFinite(uniformScale)) {
    throw new Error("Scale must be a finite number or three finite numbers.");
  }
  const scale = options.scale === undefined
    ? [1, 1, 1]
    : uniformScale !== null
      ? [uniformScale, uniformScale, uniformScale]
      : toVector(options.scale, "Scale");
  const rotation = toVector(options.rotate || [0, 0, 0], "Rotation");
  const translation = toVector(options.translate || [0, 0, 0], "Translation");
  const [rx, ry, rz] = rotation;
  const [tx, ty, tz] = translation;

  const vertices = mesh.vertices.map((vertex) => {
    let [x, y, z] = vertex.map((component, index) => component * scale[index]);
    let nextY = y * Math.cos(rx) - z * Math.sin(rx);
    let nextZ = y * Math.sin(rx) + z * Math.cos(rx);
    y = nextY;
    z = nextZ;
    const nextX = x * Math.cos(ry) + z * Math.sin(ry);
    nextZ = -x * Math.sin(ry) + z * Math.cos(ry);
    x = nextX;
    z = nextZ;
    const finalX = x * Math.cos(rz) - y * Math.sin(rz);
    const finalY = x * Math.sin(rz) + y * Math.cos(rz);
    return [finalX + tx, finalY + ty, z + tz];
  });

  return { ...mesh, vertices };
}

export function getMeshStats(mesh) {
  const triangles = triangulateMesh(mesh);
  const minima = [Infinity, Infinity, Infinity];
  const maxima = [-Infinity, -Infinity, -Infinity];
  for (const vertex of mesh.vertices) {
    for (let axis = 0; axis < 3; axis += 1) {
      minima[axis] = Math.min(minima[axis], vertex[axis]);
      maxima[axis] = Math.max(maxima[axis], vertex[axis]);
    }
  }
  const degenerateFaces = mesh.faces.filter((face) => {
    const normal = computeFaceNormal(mesh.vertices, face);
    return normal.every((component) => component === 0);
  }).length;

  return {
    vertexCount: mesh.vertices.length,
    faceCount: mesh.faces.length,
    triangleCount: triangles.length,
    degenerateFaces,
    boundingBox: { min: minima, max: maxima },
    dimensions: maxima.map((value, index) => value - minima[index]),
  };
}

export function exportObj(mesh) {
  const normals = computeVertexNormals(mesh);
  const lines = ["# Generated by VoiceForge", "o voiceforge_mesh"];
  for (const vertex of mesh.vertices) lines.push(`v ${vertex.join(" ")}`);
  for (const normal of normals) lines.push(`vn ${normal.join(" ")}`);
  for (const face of mesh.faces) {
    lines.push(`f ${face.map((index) => `${index + 1}//${index + 1}`).join(" ")}`);
  }
  return `${lines.join("\n")}\n`;
}

function float32Buffer(values) {
  const buffer = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => buffer.writeFloatLE(value, index * 4));
  return buffer;
}

function uint32Buffer(values) {
  const buffer = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => buffer.writeUInt32LE(value, index * 4));
  return buffer;
}

function padBuffer(buffer, fill = 0) {
  const remainder = buffer.length % 4;
  return remainder ? Buffer.concat([buffer, Buffer.alloc(4 - remainder, fill)]) : buffer;
}

function glbChunk(type, data) {
  const header = Buffer.alloc(8);
  header.writeUInt32LE(data.length, 0);
  header.write(type, 4, 4, "ascii");
  return Buffer.concat([header, data]);
}

export function exportGlb(mesh) {
  const triangles = triangulateMesh(mesh);
  const normals = computeVertexNormals(mesh);
  const positions = mesh.vertices.flat();
  const normalValues = normals.flat();
  const indices = triangles.flat();
  const positionBuffer = float32Buffer(positions);
  const normalBuffer = float32Buffer(normalValues);
  const indexBuffer = uint32Buffer(indices);
  const binary = Buffer.concat([positionBuffer, normalBuffer, indexBuffer]);
  const minima = [Infinity, Infinity, Infinity];
  const maxima = [-Infinity, -Infinity, -Infinity];
  for (const vertex of mesh.vertices) {
    for (let axis = 0; axis < 3; axis += 1) {
      minima[axis] = Math.min(minima[axis], vertex[axis]);
      maxima[axis] = Math.max(maxima[axis], vertex[axis]);
    }
  }

  const gltf = {
    asset: { version: "2.0", generator: "VoiceForge mesh exporter" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{
      primitives: [{
        attributes: { POSITION: 0, NORMAL: 1 },
        indices: 2,
        mode: 4,
      }],
    }],
    buffers: [{ byteLength: binary.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positionBuffer.length, target: 34962 },
      { buffer: 0, byteOffset: positionBuffer.length, byteLength: normalBuffer.length, target: 34962 },
      {
        buffer: 0,
        byteOffset: positionBuffer.length + normalBuffer.length,
        byteLength: indexBuffer.length,
        target: 34963,
      },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: mesh.vertices.length,
        type: "VEC3",
        min: minima,
        max: maxima,
      },
      {
        bufferView: 1,
        componentType: 5126,
        count: normals.length,
        type: "VEC3",
      },
      {
        bufferView: 2,
        componentType: 5125,
        count: indices.length,
        type: "SCALAR",
      },
    ],
  };

  const json = padBuffer(Buffer.from(JSON.stringify(gltf)), 0x20);
  const binaryChunk = padBuffer(binary);
  const totalLength = 12 + 8 + json.length + 8 + binaryChunk.length;
  const header = Buffer.alloc(12);
  header.write("glTF", 0, 4, "ascii");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLength, 8);
  return Buffer.concat([
    header,
    glbChunk("JSON", json),
    glbChunk("BIN\0", binaryChunk),
  ]);
}
