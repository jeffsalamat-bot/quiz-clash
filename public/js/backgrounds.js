/* Background presets and application of backgrounds (presets, gradients, images) */
(function () {
  'use strict';

  const PRESETS = [
    { id: 'confetti-fiesta', name: 'Confetti Fiesta', emoji: '🎊' },
    { id: 'neon-arcade', name: 'Neon Arcade', emoji: '🕹️' },
    { id: 'sunset-glow', name: 'Sunset Glow', emoji: '🌅' },
    { id: 'starry-celebration', name: 'Starry Celebration', emoji: '✨' },
    { id: 'tropical-party', name: 'Tropical Party', emoji: '🌴' },
    { id: 'midnight-disco', name: 'Midnight Disco', emoji: '🪩' },
  ];

  const DEFAULT = { type: 'preset', id: 'confetti-fiesta' };

  function cssUrl(src) {
    return 'url("' + String(src).replace(/["\\]/g, '') + '")';
  }

  function apply(bg, layer) {
    layer = layer || document.getElementById('bg-layer');
    if (!layer) return;
    bg = bg && typeof bg === 'object' ? bg : DEFAULT;
    layer.className = 'bg-layer';
    layer.style.background = '';
    layer.style.backgroundImage = '';
    if (bg.type === 'gradient' && bg.color1 && bg.color2) {
      layer.classList.add('bg-custom');
      layer.style.background = 'linear-gradient(' + (bg.angle || 135) + 'deg, ' + bg.color1 + ', ' + bg.color2 + ')';
      return;
    }
    if (bg.type === 'image' && bg.src) {
      layer.classList.add('bg-custom', 'bg-image');
      layer.style.backgroundImage = cssUrl(bg.src);
      return;
    }
    const id = PRESETS.some((p) => p.id === bg.id) ? bg.id : DEFAULT.id;
    layer.classList.add('bg-' + id);
  }

  function previewStyle(bg) {
    if (!bg) bg = DEFAULT;
    if (bg.type === 'gradient') return 'background: linear-gradient(' + (bg.angle || 135) + 'deg, ' + bg.color1 + ', ' + bg.color2 + ')';
    if (bg.type === 'image' && bg.src) return 'background-image: ' + cssUrl(bg.src) + '; background-size: cover; background-position: center;';
    return '';
  }

  function same(a, b) {
    return JSON.stringify(a || null) === JSON.stringify(b || null);
  }

  /** Resize + compress an uploaded image with canvas; returns a JPEG data URL. */
  function compressImageFile(file, maxDim, quality, targetLength) {
    targetLength = targetLength || 600000;
    maxDim = maxDim || 1600;
    quality = quality || 0.78;
    return new Promise((resolve, reject) => {
      if (!file || !/^image\//.test(file.type)) return reject(new Error('Please choose an image file.'));
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Could not read that image.'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Could not load that image.'));
        img.onload = () => {
          let w = img.naturalWidth || img.width;
          let h = img.naturalHeight || img.height;
          const scale = Math.min(1, maxDim / Math.max(w, h));
          w = Math.max(1, Math.round(w * scale));
          h = Math.max(1, Math.round(h * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#000';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          let q = quality;
          let data = canvas.toDataURL('image/jpeg', q);
          // keep under ~600KB of base64 to stay fast over sockets
          while (data.length > targetLength && q > 0.4) {
            q -= 0.1;
            data = canvas.toDataURL('image/jpeg', q);
          }
          resolve(data);
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  window.Backgrounds = { PRESETS, DEFAULT, apply, previewStyle, same, compressImageFile };
})();
