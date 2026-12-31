(() => {
  'use strict';

  // --- Tarifas aprobadas y parámetros base de Cota Fina (CLP, IVA 19% incluido) ---
  const FIGURE_RATES = {
    modeling: { mascota: 6000, persona: 9000 },
    print: { 8: 12000, 10: 13000, 12: 18000, 15: 26000 },
    paint: {
      mascota: { 8: 5000, 10: 6000, 12: 8000, 15: 11000 },
      persona: { 8: 6000, 10: 8000, 12: 10000, 15: 13000 }
    }
  };

  // Parámetros internos del Cotizador.html (nunca se exponen costos/márgenes al cliente)
  const WORKSHOP = {
    kg: 30000,
    machine: 800,
    labor: 6000,
    cad: 10000,
    fail: 10,
    margin: 35,
    iva: 19,
    minPrint: 12000,
    plateX: 204, // Saturn 4 Ultra 16K área útil en mm
    plateY: 110,
    plateZ: 215
  };

  const money = (n) => '$' + Math.round(n).toLocaleString('es-CL');

  function quoteFromCost(cost) {
    if (cost <= 0) return 0;
    const vat = 1 + WORKSHOP.iva / 100;
    const gross = (cost * vat) / (1 - WORKSHOP.margin / 100);
    return Math.ceil(gross / 500 - 1e-9) * 500;
  }

  function calcWorkshopPrint({ qty, cap, gramsPerUnit, hoursPerPlate, prepMin = 10, finishMin = 16, supply = 1000, pack = 1200 }) {
    const plates = Math.max(1, Math.ceil(qty / Math.max(1, cap)));
    const totalGrams = qty * gramsPerUnit;
    const totalHours = plates * hoursPerPlate;
    const minutes = plates * prepMin + qty * finishMin;
    const res = (totalGrams * WORKSHOP.kg) / 1000;
    const mac = totalHours * WORKSHOP.machine;
    const sup = plates * supply;
    const risk = ((res + mac + sup) * WORKSHOP.fail) / (100 - WORKSHOP.fail);
    const work = (minutes * WORKSHOP.labor) / 60;
    const productionCost = res + mac + sup + risk + work + pack;
    return {
      plates,
      totalGrams,
      totalHours,
      price: Math.max(WORKSHOP.minPrint, quoteFromCost(productionCost))
    };
  }

  function paintExtraByCm(cm) {
    if (cm <= 8) return 5500;
    if (cm <= 10) return 7000;
    if (cm <= 12) return 9000;
    if (cm <= 15) return 12000;
    return 15000;
  }

  // --- Estado global ---
  const state = {
    mode: 'figura',
    figura: {
      type: 'mascota',
      size: 10,
      finish: 'pintada',
      qty: 1,
      complexity: 'sencilla'
    },
    stl: {
      mesh: null, // { name, triangles, dims: [x,y,z], volumeCm3, center, radius }
      scale: 100,
      supportFactor: 1.25,
      manualSize: 8,
      manualVolume: 'media',
      qty: 1,
      finish: 'sin_pintar'
    },
    proyecto: {
      type: 'cad',
      complexity: 'basico',
      qty: 1,
      size: 'mediana'
    },
    lastQuote: null
  };

  const el = (id) => document.getElementById(id);

  // --- Visor 3D Canvas de alto contraste con realce de aristas y 3 modos ---
  const viewer = {
    rotX: -0.52,
    rotY: 0.65,
    zoom: 1.08,
    style: 'resina', // 'resina' | 'contraste' | 'malla'
    showEdges: true,
    dragging: false,
    lastX: 0,
    lastY: 0,
    raf: null,
    sampleTris: [],
    creaseEdges: []
  };

  function prepareViewerTriangles(rawTriangles, center, radius) {
    const maxTris = 4200;
    const step = Math.max(1, Math.floor(rawTriangles.length / maxTris));
    const sampled = [];
    const invR = radius > 0 ? 1 / radius : 1;

    // Mapa para detectar aristas pronunciadas (cambios de ángulo > 26°) y bordes libres
    const edgeMap = new Map();
    const qKey = (p) => `${Math.round(p[0] * 500)},${Math.round(p[1] * 500)},${Math.round(p[2] * 500)}`;

    for (let i = 0; i < rawTriangles.length; i += step) {
      const t = rawTriangles[i];
      const v0 = [(t[0] - center[0]) * invR, (t[1] - center[1]) * invR, (t[2] - center[2]) * invR];
      const v1 = [(t[3] - center[0]) * invR, (t[4] - center[1]) * invR, (t[5] - center[2]) * invR];
      const v2 = [(t[6] - center[0]) * invR, (t[7] - center[1]) * invR, (t[8] - center[2]) * invR];
      const ux = v1[0] - v0[0], uy = v1[1] - v0[1], uz = v1[2] - v0[2];
      const vx = v2[0] - v0[0], vy = v2[1] - v0[1], vz = v2[2] - v0[2];
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      const nl = Math.hypot(nx, ny, nz) || 1;
      const n = [nx / nl, ny / nl, nz / nl];
      sampled.push({ v0, v1, v2, n });

      if (step === 1 && rawTriangles.length <= 12000) {
        const pairs = [[v0, v1], [v1, v2], [v2, v0]];
        for (let k = 0; k < 3; k++) {
          const a = pairs[k][0], b = pairs[k][1];
          const ka = qKey(a), kb = qKey(b);
          const ek = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
          const prev = edgeMap.get(ek);
          if (!prev) {
            edgeMap.set(ek, { a, b, n1: n, n2: null });
          } else if (!prev.n2) {
            prev.n2 = n;
          }
        }
      }
    }

    const creases = [];
    if (edgeMap.size > 0) {
      edgeMap.forEach((e) => {
        if (!e.n2) {
          creases.push([e.a, e.b]);
        } else {
          const dot = e.n1[0] * e.n2[0] + e.n1[1] * e.n2[1] + e.n1[2] * e.n2[2];
          if (dot < 0.89) creases.push([e.a, e.b]); // arista marcada (> ~27°)
        }
      });
    }
    viewer.sampleTris = sampled;
    viewer.creaseEdges = creases.slice(0, 3500);
  }

  function syncCanvasResolution(canvas) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const tw = Math.max(320, Math.round((rect.width || 560) * dpr));
    const th = Math.max(240, Math.round((rect.height || 270) * dpr));
    if (canvas.width !== tw || canvas.height !== th) {
      canvas.width = tw;
      canvas.height = th;
    }
  }

  function renderViewer() {
    const canvas = el('stl-canvas');
    if (!canvas || !state.stl.mesh) return;
    syncCanvasResolution(canvas);
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Fondo de alto contraste tipo estudio CAD
    const grad = ctx.createRadialGradient(w * 0.5, h * 0.45, w * 0.04, w * 0.5, h * 0.5, w * 0.72);
    if (viewer.style === 'contraste') {
      grad.addColorStop(0, '#14252d');
      grad.addColorStop(1, '#050b0e');
    } else if (viewer.style === 'malla') {
      grad.addColorStop(0, '#0d2630');
      grad.addColorStop(1, '#051015');
    } else {
      grad.addColorStop(0, '#1b3b47');
      grad.addColorStop(1, '#08151a');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    const cosY = Math.cos(viewer.rotY), sinY = Math.sin(viewer.rotY);
    const cosX = Math.cos(viewer.rotX), sinX = Math.sin(viewer.rotX);
    const scale = Math.min(w, h) * 0.42 * viewer.zoom;
    const cx = w * 0.5;
    const cy = h * 0.52;

    const proj = (v) => {
      const x1 = v[0] * cosY + v[2] * sinY;
      const z1 = -v[0] * sinY + v[2] * cosY;
      const y2 = v[1] * cosX - z1 * sinX;
      const z2 = v[1] * sinX + z1 * cosX;
      const persp = 3.6 / (3.6 - z2 * 0.65);
      return [cx + x1 * scale * persp, cy - y2 * scale * persp, z2];
    };

    // Grilla sutil de plataforma de impresión para referencia espacial
    ctx.save();
    ctx.strokeStyle = 'rgba(235, 176, 138, 0.14)';
    ctx.lineWidth = Math.max(1, w / 560);
    const gridY = -0.82;
    for (let g = -1; g <= 1.001; g += 0.5) {
      const a = proj([g, gridY, -1]);
      const b = proj([g, gridY, 1]);
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
      const c = proj([-1, gridY, g]);
      const d = proj([1, gridY, g]);
      ctx.beginPath(); ctx.moveTo(c[0], c[1]); ctx.lineTo(d[0], d[1]); ctx.stroke();
    }
    ctx.restore();

    // Vectores de iluminación de estudio (clave + relleno + contra)
    const L1 = [0.55, 0.68, 0.48];
    const L2 = [-0.65, -0.25, 0.72];
    const H1 = [0.33, 0.41, 0.85]; // half-vector especular

    const drawList = [];
    for (let i = 0; i < viewer.sampleTris.length; i++) {
      const tri = viewer.sampleTris[i];
      const p0 = proj(tri.v0);
      const p1 = proj(tri.v1);
      const p2 = proj(tri.v2);

      // Rotar normal a espacio de cámara
      const n1x = tri.n[0] * cosY + tri.n[2] * sinY;
      const n1z = -tri.n[0] * sinY + tri.n[2] * cosY;
      const n2y = tri.n[1] * cosX - n1z * sinX;
      const n2z = tri.n[1] * sinX + n1z * cosX;

      // Iluminación de doble cara (evita caras negras si un STL tiene normales invertidas)
      const flip = n2z < 0 ? -1 : 1;
      const nx = n1x * flip, ny = n2y * flip, nz = n2z * flip;

      const diff1 = Math.max(0, nx * L1[0] + ny * L1[1] + nz * L1[2]);
      const diff2 = Math.max(0, nx * L2[0] + ny * L2[1] + nz * L2[2]);
      const spec = Math.pow(Math.max(0, nx * H1[0] + ny * H1[1] + nz * H1[2]), 18);
      const rim = Math.pow(1 - Math.max(0, Math.min(1, nz)), 2.4);

      drawList.push({
        p0, p1, p2,
        z: (p0[2] + p1[2] + p2[2]) / 3,
        diff1, diff2, spec, rim
      });
    }

    drawList.sort((a, b) => a.z - b.z);

    const lw = Math.max(0.75, w / 650);
    for (let i = 0; i < drawList.length; i++) {
      const d = drawList[i];
      ctx.beginPath();
      ctx.moveTo(d.p0[0], d.p0[1]);
      ctx.lineTo(d.p1[0], d.p1[1]);
      ctx.lineTo(d.p2[0], d.p2[1]);
      ctx.closePath();

      if (viewer.style === 'malla') {
        ctx.fillStyle = `rgba(16, 47, 56, ${0.35 + d.diff1 * 0.25})`;
        ctx.fill();
        ctx.strokeStyle = `rgba(242, 190, 157, ${0.42 + d.diff1 * 0.45})`;
        ctx.lineWidth = lw;
        ctx.stroke();
      } else if (viewer.style === 'contraste') {
        // Modo alto contraste: marfil/durazno brillante con relieve marcado y contorno nítido
        const lum = 0.22 + d.diff1 * 0.68 + d.diff2 * 0.14;
        const r = Math.min(255, Math.round(252 * lum + d.spec * 95 + d.rim * 55));
        const g = Math.min(250, Math.round(196 * lum + d.spec * 85 + d.rim * 35));
        const b = Math.min(242, Math.round(154 * lum + d.spec * 80 + d.rim * 18));
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fill();
        if (viewer.showEdges) {
          ctx.strokeStyle = 'rgba(12, 28, 34, 0.34)';
          ctx.lineWidth = lw * 0.7;
          ctx.stroke();
        }
      } else {
        // Modo Resina 16K: gris perla brillante (como resina real) + brillo especular + rim cálido
        const base = 0.26 + d.diff1 * 0.64 + d.diff2 * 0.16;
        const r = Math.min(255, Math.round(198 * base + d.spec * 95 + d.rim * 68));
        const g = Math.min(255, Math.round(212 * base + d.spec * 95 + d.rim * 42));
        const b = Math.min(255, Math.round(220 * base + d.spec * 95 + d.rim * 24));
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fill();
        if (viewer.showEdges && viewer.creaseEdges.length === 0) {
          ctx.strokeStyle = 'rgba(12, 34, 42, 0.26)';
          ctx.lineWidth = lw * 0.65;
          ctx.stroke();
        }
      }
    }

    // Resaltador dedicado de aristas pronunciadas / detalles geométricos
    if (viewer.showEdges && viewer.style !== 'malla' && viewer.creaseEdges.length > 0) {
      ctx.save();
      ctx.strokeStyle = viewer.style === 'contraste' ? 'rgba(9, 22, 28, 0.78)' : 'rgba(235, 176, 138, 0.72)';
      ctx.lineWidth = Math.max(1.1, w / 460);
      ctx.beginPath();
      for (let i = 0; i < viewer.creaseEdges.length; i++) {
        const edge = viewer.creaseEdges[i];
        const a = proj(edge[0]);
        const b = proj(edge[1]);
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
      }
      ctx.stroke();
      ctx.restore();
    }
  }

  function startViewerLoop() {
    if (viewer.raf) cancelAnimationFrame(viewer.raf);
    const tick = () => {
      if (!state.stl.mesh) return;
      if (!viewer.dragging) viewer.rotY += 0.0045;
      renderViewer();
      viewer.raf = requestAnimationFrame(tick);
    };
    viewer.raf = requestAnimationFrame(tick);
  }

  // --- Parser STL (binario y ASCII) ---
  function parseSTL(buffer, filename) {
    const view = new DataView(buffer);
    let isBinary = false;
    if (buffer.byteLength > 84) {
      const count = view.getUint32(80, true);
      if (84 + count * 50 === buffer.byteLength) isBinary = true;
    }

    const triangles = [];
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let signedVol = 0;

    const addTri = (x0, y0, z0, x1, y1, z1, x2, y2, z2) => {
      triangles.push([x0, y0, z0, x1, y1, z1, x2, y2, z2]);
      minX = Math.min(minX, x0, x1, x2);
      minY = Math.min(minY, y0, y1, y2);
      minZ = Math.min(minZ, z0, z1, z2);
      maxX = Math.max(maxX, x0, x1, x2);
      maxY = Math.max(maxY, y0, y1, y2);
      maxZ = Math.max(maxZ, z0, z1, z2);
      signedVol +=
        (x0 * (y1 * z2 - z1 * y2) -
          y0 * (x1 * z2 - z1 * x2) +
          z0 * (x1 * y2 - y1 * x2)) / 6;
    };

    if (isBinary) {
      const count = view.getUint32(80, true);
      let off = 84;
      for (let i = 0; i < count; i++) {
        off += 12; // normal
        const x0 = view.getFloat32(off, true);
        const y0 = view.getFloat32(off + 4, true);
        const z0 = view.getFloat32(off + 8, true);
        const x1 = view.getFloat32(off + 12, true);
        const y1 = view.getFloat32(off + 16, true);
        const z1 = view.getFloat32(off + 20, true);
        const x2 = view.getFloat32(off + 24, true);
        const y2 = view.getFloat32(off + 28, true);
        const z2 = view.getFloat32(off + 32, true);
        off += 38; // 36 bytes verts + 2 attr
        addTri(x0, y0, z0, x1, y1, z1, x2, y2, z2);
      }
    } else {
      const text = new TextDecoder('utf-8').decode(buffer);
      const regex = /vertex\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)/g;
      const verts = [];
      let m;
      while ((m = regex.exec(text)) !== null) {
        verts.push([parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3])]);
        if (verts.length === 3) {
          addTri(
            verts[0][0], verts[0][1], verts[0][2],
            verts[1][0], verts[1][1], verts[1][2],
            verts[2][0], verts[2][1], verts[2][2]
          );
          verts.length = 0;
        }
      }
    }

    if (!triangles.length || !isFinite(minX)) {
      throw new Error('No se encontraron triángulos válidos en el archivo STL.');
    }

    const dx = Math.max(0.1, maxX - minX);
    const dy = Math.max(0.1, maxY - minY);
    const dz = Math.max(0.1, maxZ - minZ);
    const center = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
    const radius = Math.hypot(dx, dy, dz) / 2;
    const volumeCm3 = Math.max(0.5, Math.abs(signedVol) / 1000);

    return {
      name: filename,
      triangles,
      dims: [dx, dy, dz],
      volumeCm3,
      center,
      radius
    };
  }

  // Genera una muestra paramétrica (brida técnica Ø 48 mm × 16 mm) para probar sin archivo
  function buildSampleMesh() {
    const tris = [];
    const segs = 28;
    const rOut = 24, rIn = 8, h = 16;
    const pushQuad = (a, b, c, d) => {
      tris.push([...a, ...b, ...c]);
      tris.push([...a, ...c, ...d]);
    };
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);
      // Outer cylinder
      pushQuad([rOut * c0, 0, rOut * s0], [rOut * c1, 0, rOut * s1], [rOut * c1, h, rOut * s1], [rOut * c0, h, rOut * s0]);
      // Inner hole
      pushQuad([rIn * c0, h, rIn * s0], [rIn * c1, h, rIn * s1], [rIn * c1, 0, rIn * s1], [rIn * c0, 0, rIn * s0]);
      // Top ring
      pushQuad([rIn * c0, h, rIn * s0], [rOut * c0, h, rOut * s0], [rOut * c1, h, rOut * s1], [rIn * c1, h, rIn * s1]);
      // Bottom ring
      pushQuad([rOut * c0, 0, rOut * s0], [rIn * c0, 0, rIn * s0], [rIn * c1, 0, rIn * s1], [rOut * c1, 0, rOut * s1]);
    }
    return {
      name: 'Muestra_Brida_48mm.stl (ejemplo)',
      triangles: tris,
      dims: [48, 48, 16],
      volumeCm3: 11.4,
      center: [0, h / 2, 0],
      radius: 26
    };
  }

  function loadMeshIntoUI(mesh) {
    state.stl.mesh = mesh;
    state.stl.scale = 100;
    el('stl-scale').value = 100;
    el('stl-scale-val').textContent = '100';
    el('stl-filename').textContent = mesh.name;
    el('stl-empty').hidden = true;
    el('stl-loaded').hidden = false;
    el('stl-scale-row').hidden = false;
    el('stl-manual-box').hidden = true;
    prepareViewerTriangles(mesh.triangles, mesh.center, mesh.radius);
    startViewerLoop();
    recalculate();
  }

  function clearMeshFromUI() {
    state.stl.mesh = null;
    if (viewer.raf) cancelAnimationFrame(viewer.raf);
    el('stl-file').value = '';
    el('stl-empty').hidden = false;
    el('stl-loaded').hidden = true;
    el('stl-scale-row').hidden = true;
    el('stl-manual-box').hidden = false;
    recalculate();
  }

  // --- Motor de cálculo ---
  function calculateCurrent() {
    if (state.mode === 'figura') {
      const { type, size, finish, qty, complexity } = state.figura;
      const modelCost = FIGURE_RATES.modeling[type];
      const printUnit = FIGURE_RATES.print[size];
      const paintUnit = finish === 'pintada' ? FIGURE_RATES.paint[type][size] : 0;
      const baseTotal = modelCost + qty * (printUnit + paintUnit);
      const labelType = type === 'mascota' ? 'Mascota' : 'Persona';
      const labelFinish = finish === 'pintada' ? 'Pintura y barniz' : 'Un solo tono (sin pintar)';

      const rows = [
        [`Modelado simple (${labelType}, 1 diseño)`, money(modelCost)],
        [`Impresión 16K (${size} cm × ${qty})`, money(printUnit * qty)]
      ];
      if (paintUnit > 0) {
        rows.push([`Pintura y barniz (× ${qty})`, money(paintUnit * qty)]);
      }
      rows.push(['Envío a todo Chile', 'Cotizado aparte']);

      let priceText = money(baseTotal);
      let subText = `IVA incluido · ${qty > 1 ? money(baseTotal / qty) + ' aprox. por unidad · ' : ''}Envío aparte`;
      let note = 'Valor inicial por figura sencilla, base simple y una revisión digital antes de imprimir.';

      if (complexity === 'detalle') {
        const high = baseTotal + 9000 + (finish === 'pintada' ? 5500 * qty : 0);
        priceText = `${money(baseTotal)} – ${money(high)}`;
        note = 'Rango referencial para pelaje complejo, accesorios o pose especial. Confirmamos el valor exacto al revisar tus fotos.';
      } else if (complexity === 'realismo') {
        priceText = `Desde ${money(baseTotal)}`;
        note = 'Los grupos y retratos de alto realismo se cotizan aparte según tus fotos, pose y nivel de detalle.';
      }

      return {
        title: `Figura personalizada · ${labelType} ${size} cm`,
        details: [
          `Tipo: ${labelType}`,
          `Medida: ${size} cm (lado más largo con base)`,
          `Acabado: ${labelFinish}`,
          `Cantidad: ${qty} ${qty === 1 ? 'unidad' : 'unidades idénticas'}`,
          `Complejidad: ${complexity === 'sencilla' ? 'Sencilla' : complexity === 'detalle' ? 'Con detalle extra' : 'Grupo / alto realismo'}`
        ],
        priceText,
        subText,
        rows,
        note
      };
    }

    if (state.mode === 'stl') {
      const { mesh, scale, supportFactor, manualSize, manualVolume, qty, finish } = state.stl;
      let dx, dy, dz, volumeCm3, gramsPerUnit, sourceLabel;

      if (mesh) {
        const s = scale / 100;
        dx = mesh.dims[0] * s;
        dy = mesh.dims[1] * s;
        dz = mesh.dims[2] * s;
        volumeCm3 = mesh.volumeCm3 * s * s * s;
        gramsPerUnit = Math.max(5, volumeCm3 * 1.15 * supportFactor);
        sourceLabel = `Archivo ${mesh.name} (${scale}%)`;
      } else {
        const cm = manualSize;
        const mm = cm * 10;
        const factor = manualVolume === 'ligera' ? 0.14 : manualVolume === 'maciza' ? 0.42 : 0.24;
        dx = mm * 0.65;
        dy = mm * 0.65;
        dz = mm;
        volumeCm3 = Math.max(2, cm * cm * cm * factor);
        gramsPerUnit = Math.max(6, volumeCm3 * 1.15 * 1.25);
        sourceLabel = `Estimación manual (${cm} cm · masa ${manualVolume})`;
      }

      const fitX = Math.max(1, Math.floor(WORKSHOP.plateX / (Math.min(dx, dy) + 6)));
      const fitY = Math.max(1, Math.floor(WORKSHOP.plateY / (Math.min(Math.max(dx, dy), WORKSHOP.plateY) + 6)));
      const cap = Math.max(1, fitX * fitY);
      const printHeight = Math.min(dz, WORKSHOP.plateZ);
      const hoursPerPlate = Math.max(1.3, (printHeight / 0.05) * 4.2 / 3600 + 0.4);
      const finishMin = Math.min(45, Math.max(12, Math.round(gramsPerUnit * 0.35 + 10)));

      const job = calcWorkshopPrint({
        qty,
        cap,
        gramsPerUnit,
        hoursPerPlate,
        prepMin: 10,
        finishMin,
        supply: 1000,
        pack: 1200
      });

      const maxCm = Math.max(dx, dy, dz) / 10;
      const paintTotal = finish === 'pintada' ? paintExtraByCm(maxCm) * qty : 0;
      const total = job.price + paintTotal;

      // Actualiza métricas en tarjeta STL si hay malla cargada
      if (mesh) {
        el('stl-dims').textContent = `${dx.toFixed(1)} × ${dy.toFixed(1)} × ${dz.toFixed(1)} mm`;
        el('stl-vol').textContent = `${volumeCm3.toFixed(1)} cm³`;
        el('stl-grams-out').textContent = `${gramsPerUnit.toFixed(0)} g / u.`;
        el('stl-plates-out').textContent = `${job.plates} ${job.plates === 1 ? 'bandeja' : 'bandejas'}`;

        const exceeds = dx > WORKSHOP.plateX || dy > WORKSHOP.plateY || dz > WORKSHOP.plateZ;
        el('stl-warning').hidden = !exceeds;
        if (exceeds) {
          el('stl-warning').textContent = 'Esta pieza supera el tamaño de una bandeja individual. Podemos imprimirla por módulos o ajustar la escala contigo.';
        }
      }

      const rows = [
        [`Impresión 16K (${qty} ${qty === 1 ? 'unid.' : 'unid.'})`, money(job.price)]
      ];
      if (paintTotal > 0) {
        rows.push([`Pintura y barniz (× ${qty})`, money(paintTotal)]);
      }
      rows.push(['Lavado, curado y retiro de soportes', 'Incluido']);
      rows.push(['Envío a todo Chile', 'Cotizado aparte']);

      return {
        title: mesh ? `Impresión 3D · ${mesh.name}` : `Impresión 3D desde archivo (${manualSize} cm)`,
        details: [
          `Origen: ${sourceLabel}`,
          `Medidas estimadas: ${(dx / 10).toFixed(1)} × ${(dy / 10).toFixed(1)} × ${(dz / 10).toFixed(1)} cm`,
          `Cantidad: ${qty} ${qty === 1 ? 'unidad' : 'unidades'}`,
          `Terminación: ${finish === 'pintada' ? 'Pintura a pedido + barniz' : 'Resina sin pintar'}`
        ],
        priceText: money(total),
        subText: `IVA incluido · ${qty > 1 ? money(total / qty) + ' aprox. por unidad · ' : ''}Envío aparte`,
        rows,
        note: 'Estimación automática en base a volumen, soportes y tiempo de máquina. Confirmamos el valor exacto al revisar tu archivo 3D.'
      };
    }

    // MODO 3: PROYECTO A MEDIDA / CAD / MAQUETA
    const { type, complexity, qty, size } = state.proyecto;
    const hoursMap = { basico: 2, medio: 3.5, alto: 5.5 };
    const designHours = hoursMap[complexity];
    const designPrice = quoteFromCost(designHours * WORKSHOP.cad);
    const isDigitalOnly = type === 'solo_stl';

    let printPrice = 0;
    if (!isDigitalOnly) {
      const sizeSpecs = {
        pequena: { grams: 14, hours: 2.2, cap: 4, finishMin: 18 },
        mediana: { grams: 32, hours: 3.4, cap: 2, finishMin: 28 },
        grande: { grams: 68, hours: 5.2, cap: 1, finishMin: 40 }
      }[size];
      printPrice = calcWorkshopPrint({
        qty,
        cap: sizeSpecs.cap,
        gramsPerUnit: sizeSpecs.grams,
        hoursPerPlate: sizeSpecs.hours,
        prepMin: 10,
        finishMin: sizeSpecs.finishMin,
        supply: 1100,
        pack: 1500
      }).price;
    }

    const total = designPrice + printPrice;
    const typeLabel = type === 'cad' ? 'Prototipo técnico / CAD' : type === 'arquitectura' ? 'Maqueta de arquitectura' : 'Solo modelado digital (.STL)';
    const rows = [
      ['Diseño y modelado 3D (1 revisión)', money(designPrice)]
    ];
    if (!isDigitalOnly) {
      rows.push([`Fabricación en resina (× ${qty})`, money(printPrice)]);
      rows.push(['Envío a todo Chile', 'Cotizado aparte']);
    } else {
      rows.push(['Entrega digital en archivo .STL', 'Incluido']);
    }

    return {
      title: `Proyecto a medida · ${typeLabel}`,
      details: [
        `Categoría: ${typeLabel}`,
        `Complejidad: ${complexity === 'basico' ? 'Básica' : complexity === 'medio' ? 'Intermedia' : 'Avanzada'}`,
        isDigitalOnly ? 'Entrega: Archivo digital .STL' : `Impresión: ${qty} ${qty === 1 ? 'unidad' : 'unidades'} (${size})`
      ],
      priceText: money(total),
      subText: isDigitalOnly ? 'IVA incluido · Entrega digital' : 'IVA incluido · Envío aparte según comuna',
      rows,
      note: 'Presupuesto referencial sujeto a revisión de planos, medidas críticas o escala antes de iniciar el trabajo.'
    };
  }

  function buildOrderMessage(code = '') {
    const q = state.lastQuote;
    if (!q) return '';
    const name = el('bk-name').value.trim();
    const contact = el('bk-contact').value.trim();
    const comuna = el('bk-comuna').value.trim();
    const dateVal = el('bk-date').value;
    const notes = el('bk-notes').value.trim();

    const lines = [
      `¡Hola Cota Fina! Quiero agendar este pedido${code ? ` (${code})` : ''}:`,
      '',
      `• Proyecto: ${q.title}`,
      ...q.details.map((d) => `• ${d}`),
      `• Valor estimado: ${q.priceText} CLP (IVA incluido, envío aparte)`,
      ''
    ];
    if (name) lines.push(`• Nombre: ${name}`);
    if (contact) lines.push(`• Contacto: ${contact}`);
    if (comuna) lines.push(`• Comuna / región: ${comuna}`);
    if (dateVal) lines.push(`• Fecha ideal: ${dateVal}`);
    if (notes) lines.push(`• Comentarios: ${notes}`);
    lines.push('', 'Adjunto mis fotos o archivo 3D para confirmar valor final y plazos.');
    return lines.join('\n');
  }

  function recalculate() {
    const q = calculateCurrent();
    state.lastQuote = q;
    el('sum-total').textContent = q.priceText;
    el('sum-sub').textContent = q.subText;
    el('sum-note').textContent = q.note;
    el('sum-breakdown').innerHTML = q.rows
      .map(([k, v]) => `<div class="sum-row"><span>${k}</span><b>${v}</b></div>`)
      .join('');
    el('bk-message-preview').textContent = buildOrderMessage();
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    }
  }

  // --- Historial local de solicitudes ---
  function loadSavedOrders() {
    try {
      return JSON.parse(localStorage.getItem('cotafina_orders_v1') || '[]');
    } catch {
      return [];
    }
  }

  function renderSavedOrders() {
    const list = loadSavedOrders();
    const wrap = el('saved-orders');
    const ul = el('saved-orders-list');
    if (!list.length) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    ul.innerHTML = list
      .slice(0, 4)
      .map((o) => `<li><span><b>${o.code}</b> · ${o.title}</span><span>${o.price}</span></li>`)
      .join('');
  }

  function saveOrder(code) {
    const list = loadSavedOrders();
    list.unshift({
      code,
      title: state.lastQuote.title,
      price: state.lastQuote.priceText,
      createdAt: new Date().toISOString()
    });
    try {
      localStorage.setItem('cotafina_orders_v1', JSON.stringify(list.slice(0, 8)));
    } catch {}
    renderSavedOrders();
  }

  // --- Event wiring ---
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.mode;
      state.mode = mode;
      document.querySelectorAll('.tab-btn').forEach((b) => b.setAttribute('aria-selected', b.dataset.mode === mode ? 'true' : 'false'));
      document.querySelectorAll('.mode-pane').forEach((p) => { p.hidden = p.dataset.pane !== mode; });
      recalculate();
    });
  });

  // Figura controls
  el('fig-type-group').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-fig-type]');
    if (!btn) return;
    state.figura.type = btn.dataset.figType;
    el('fig-type-group').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
    recalculate();
  });

  el('fig-size-group').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-fig-size]');
    if (!btn) return;
    state.figura.size = Number(btn.dataset.figSize);
    el('fig-size-group').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
    recalculate();
  });

  el('fig-finish-group').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-fig-finish]');
    if (!btn) return;
    state.figura.finish = btn.dataset.figFinish;
    el('fig-finish-group').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
    recalculate();
  });

  function wireStepper(inputId, minusId, plusId, min, max, onChange) {
    const inp = el(inputId);
    const apply = (val) => {
      const clamped = Math.max(min, Math.min(max, Math.round(Number(val) || min)));
      inp.value = clamped;
      onChange(clamped);
      recalculate();
    };
    el(minusId).addEventListener('click', () => apply(Number(inp.value) - 1));
    el(plusId).addEventListener('click', () => apply(Number(inp.value) + 1));
    inp.addEventListener('input', () => apply(inp.value));
  }

  wireStepper('fig-qty', 'fig-qty-minus', 'fig-qty-plus', 1, 20, (v) => { state.figura.qty = v; });
  el('fig-complexity').addEventListener('change', (e) => {
    state.figura.complexity = e.target.value;
    recalculate();
  });

  // STL controls
  const dropzone = el('stl-dropzone');
  const fileInput = el('stl-file');
  el('stl-browse-btn').addEventListener('click', () => fileInput.click());
  el('stl-sample-btn').addEventListener('click', () => loadMeshIntoUI(buildSampleMesh()));
  el('stl-clear-btn').addEventListener('click', clearMeshFromUI);

  function handleFile(file) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.stl')) {
      alert('Por ahora la lectura automática admite archivos .STL. Si tienes .OBJ o .3MF, usa la estimación manual y envíalo por DM.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const mesh = parseSTL(reader.result, file.name);
        loadMeshIntoUI(mesh);
      } catch (err) {
        alert(err.message || 'No pudimos leer este archivo STL.');
      }
    };
    reader.readAsArrayBuffer(file);
  }

  fileInput.addEventListener('change', (e) => handleFile(e.target.files[0]));
  dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('dragover'); });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    if (e.dataTransfer.files.length) handleFile(e.dataTransfer.files[0]);
  });

  // Drag rotation & zoom on 3D canvas
  const canvas = el('stl-canvas');
  canvas.addEventListener('pointerdown', (e) => {
    viewer.dragging = true;
    viewer.lastX = e.clientX;
    viewer.lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!viewer.dragging) return;
    viewer.rotY += (e.clientX - viewer.lastX) * 0.012;
    viewer.rotX = Math.max(-1.45, Math.min(1.45, viewer.rotX + (e.clientY - viewer.lastY) * 0.012));
    viewer.lastX = e.clientX;
    viewer.lastY = e.clientY;
    renderViewer();
  });
  canvas.addEventListener('pointerup', () => { viewer.dragging = false; });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 0.91;
    viewer.zoom = Math.max(0.55, Math.min(2.4, viewer.zoom * factor));
    renderViewer();
  }, { passive: false });

  // Viewer toolbar controls
  document.querySelectorAll('[data-vstyle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      viewer.style = btn.dataset.vstyle;
      document.querySelectorAll('[data-vstyle]').forEach((b) => b.classList.toggle('active', b === btn));
      renderViewer();
    });
  });
  el('v-edges-btn').addEventListener('click', (e) => {
    viewer.showEdges = !viewer.showEdges;
    e.currentTarget.classList.toggle('active', viewer.showEdges);
    renderViewer();
  });
  el('v-zoom-in').addEventListener('click', () => {
    viewer.zoom = Math.min(2.4, viewer.zoom * 1.16);
    renderViewer();
  });
  el('v-zoom-out').addEventListener('click', () => {
    viewer.zoom = Math.max(0.55, viewer.zoom / 1.16);
    renderViewer();
  });
  el('v-reset').addEventListener('click', () => {
    viewer.rotX = -0.52;
    viewer.rotY = 0.65;
    viewer.zoom = 1.08;
    renderViewer();
  });

  el('stl-scale').addEventListener('input', (e) => {
    state.stl.scale = Number(e.target.value);
    el('stl-scale-val').textContent = state.stl.scale;
    recalculate();
  });
  el('stl-support-density').addEventListener('change', (e) => {
    state.stl.supportFactor = Number(e.target.value);
    recalculate();
  });
  el('manual-size').addEventListener('input', (e) => {
    state.stl.manualSize = Number(e.target.value);
    el('manual-size-val').textContent = state.stl.manualSize;
    recalculate();
  });
  el('manual-volume').addEventListener('change', (e) => {
    state.stl.manualVolume = e.target.value;
    recalculate();
  });
  wireStepper('stl-qty', 'stl-qty-minus', 'stl-qty-plus', 1, 50, (v) => { state.stl.qty = v; });
  el('stl-finish').addEventListener('change', (e) => {
    state.stl.finish = e.target.value;
    recalculate();
  });

  // Proyecto a medida controls
  el('proj-type-group').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-proj-type]');
    if (!btn) return;
    state.proyecto.type = btn.dataset.projType;
    el('proj-type-group').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
    const digital = state.proyecto.type === 'solo_stl';
    el('proj-qty-wrap').hidden = digital;
    el('proj-size-wrap').hidden = digital;
    recalculate();
  });
  el('proj-complexity').addEventListener('change', (e) => {
    state.proyecto.complexity = e.target.value;
    recalculate();
  });
  el('proj-size').addEventListener('change', (e) => {
    state.proyecto.size = e.target.value;
    recalculate();
  });
  wireStepper('proj-qty', 'proj-qty-minus', 'proj-qty-plus', 1, 30, (v) => { state.proyecto.qty = v; });

  // Presets desde la sección de precios
  document.querySelectorAll('.select-preset').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [type, size] = btn.dataset.preset.split('-');
      state.mode = 'figura';
      state.figura.type = type;
      state.figura.size = Number(size);
      state.figura.finish = 'pintada';
      state.figura.qty = 1;
      state.figura.complexity = 'sencilla';

      document.querySelectorAll('.tab-btn').forEach((b) => b.setAttribute('aria-selected', b.dataset.mode === 'figura' ? 'true' : 'false'));
      document.querySelectorAll('.mode-pane').forEach((p) => { p.hidden = p.dataset.pane !== 'figura'; });
      el('fig-type-group').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.figType === type));
      el('fig-size-group').querySelectorAll('button').forEach((b) => b.classList.toggle('active', Number(b.dataset.figSize) === Number(size)));
      el('fig-finish-group').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.figFinish === 'pintada'));
      el('fig-qty').value = 1;
      el('fig-complexity').value = 'sencilla';
      recalculate();
      el('cotizador').scrollIntoView({ behavior: 'smooth' });
    });
  });

  // Quick copy
  el('quick-copy-btn').addEventListener('click', async () => {
    const ok = await copyText(buildOrderMessage());
    el('quick-copy-msg').textContent = ok ? 'Cotización copiada al portapapeles.' : 'Copia el resumen desde la sección Agendar.';
    setTimeout(() => { el('quick-copy-msg').textContent = ''; }, 3500);
  });

  // Live preview update on booking inputs
  ['bk-name', 'bk-contact', 'bk-comuna', 'bk-date', 'bk-notes'].forEach((id) => {
    el(id).addEventListener('input', () => {
      el('bk-message-preview').textContent = buildOrderMessage();
    });
  });

  // Booking submit
  el('booking-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const now = new Date();
    const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
    const rand = Math.floor(1000 + Math.random() * 9000);
    const code = `CF-${stamp}-${rand}`;
    const msg = buildOrderMessage(code);
    el('bk-message-preview').textContent = msg;
    saveOrder(code);
    const copied = await copyText(msg);

    el('bk-code').textContent = `Solicitud registrada · ${code}`;
    el('bk-feedback-text').textContent = copied
      ? 'Tu resumen ya quedó copiado al portapapeles. Pega el mensaje en el DM de @cotafina.3d y adjunta tus fotos o archivo 3D.'
      : 'Copia el resumen de la derecha, pégalo en el DM de @cotafina.3d y adjunta tus fotos o archivo 3D.';
    el('bk-feedback').hidden = false;
  });

  el('bk-copy-only').addEventListener('click', async () => {
    const ok = await copyText(el('bk-message-preview').textContent);
    el('bk-code').textContent = ok ? 'Resumen copiado' : 'Selecciona y copia el texto';
    el('bk-feedback-text').textContent = 'Listo para pegar en Instagram DM (@cotafina.3d) o WhatsApp.';
    el('bk-feedback').hidden = false;
  });

  el('bk-print').addEventListener('click', () => {
    el('print-meta').textContent = `${new Date().toLocaleDateString('es-CL')} · @cotafina.3d`;
    el('print-body').textContent = el('bk-message-preview').textContent;
    window.print();
  });

  // Inicialización
  renderSavedOrders();
  recalculate();
})();
