// Boyanmadan önce çalışır: seçilen tema hatırlanır, seçim yoksa sistem ayarı geçerlidir.
try { const t = localStorage.getItem('tema'); if (t) document.documentElement.dataset.theme = t; } catch {}
