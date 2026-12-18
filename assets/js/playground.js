// Playground page: the two carousels (camera roll, motion clips) and the pronunciation button.
// Without this script every album and clip is listed one under the other.
(function () {
  // The season we are in (northern hemisphere), so the motion card can open on the matching clip.
  function season() {
    var m = new Date().getMonth();                     // 0 = January
    return m === 11 || m < 2 ? 'winter' : m < 5 ? 'spring' : m < 8 ? 'summer' : 'autumn';
  }

  document.querySelectorAll('[data-carousel]').forEach(function (root) {
    var stage = root.querySelector('.pg-stage');
    var slides = [].slice.call(root.querySelectorAll('.pg-slide'));
    var tabs = [].slice.call(root.querySelectorAll('.pg-tabs [role="tab"]'));
    var dots = [].slice.call(root.querySelectorAll('.pg-dots button'));
    if (!stage || !slides.length) return;
    var current = -1, onScreen = true, leaveTimer = null;

    // which one shows first
    var start = 0;
    if (root.getAttribute('data-start') === 'season') {
      var nowSeason = season();
      tabs.forEach(function (t, k) { if (t.textContent.trim().toLowerCase() === nowSeason) start = k; });
    }

    function video(i) { return slides[i] ? slides[i].querySelector('video') : null; }
    function play(i) {
      var v = video(i);
      if (!v || !onScreen) return;
      v.muted = true;
      var p = v.play();
      if (p && p.catch) p.catch(function () {});
    }

    function show(i, focus) {
      i = (i + slides.length) % slides.length;
      if (i === current) return;
      var prev = current;
      current = i;
      slides.forEach(function (s, k) {
        s.classList.toggle('is-active', k === i);
        // the slide being replaced stays under the new one while it fades in
        s.classList.toggle('is-leaving', k === prev);
      });
      clearTimeout(leaveTimer);
      leaveTimer = setTimeout(function () {
        slides.forEach(function (s, k) {
          s.classList.remove('is-leaving');
          var v = s.querySelector('video');
          if (v && k !== current && !v.paused) v.pause();
        });
      }, 400);
      tabs.forEach(function (t, k) {
        t.setAttribute('aria-selected', k === i ? 'true' : 'false');
        if (k === i) t.removeAttribute('tabindex'); else t.setAttribute('tabindex', '-1');
      });
      dots.forEach(function (d, k) { d.classList.toggle('is-active', k === i); });
      play(i);
      if (focus && tabs[i]) tabs[i].focus();
    }

    // clips: no player bar, and only the one that is showing plays
    slides.forEach(function (s) { var v = s.querySelector('video'); if (v) v.removeAttribute('controls'); });

    tabs.forEach(function (t, k) {
      t.addEventListener('click', function () { show(k); });
      t.addEventListener('keydown', function (e) {
        var to = e.key === 'ArrowRight' ? current + 1 : e.key === 'ArrowLeft' ? current - 1
          : e.key === 'Home' ? 0 : e.key === 'End' ? slides.length - 1 : null;
        if (to === null) return;
        e.preventDefault();
        show(to, true);
      });
    });
    dots.forEach(function (d, k) { d.addEventListener('click', function () { show(k); }); });

    // swipe sideways on a touch screen
    var sx = 0, sy = 0, tracking = false;
    stage.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse') return;
      tracking = true; sx = e.clientX; sy = e.clientY;
    });
    stage.addEventListener('pointerup', function (e) {
      if (!tracking) return;
      tracking = false;
      var dx = e.clientX - sx, dy = e.clientY - sy;
      if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) show(current + (dx < 0 ? 1 : -1));
    });
    stage.addEventListener('pointercancel', function () { tracking = false; });

    // Scrolling over the card (mouse wheel or trackpad) goes through the albums / clips, one per
    // step, round and round: after the last one comes the first again. The page itself does not
    // scroll while the pointer is over the card. Only while the cards sit side by side: in the
    // one-column layout the page has to scroll past them.
    var wide = window.matchMedia ? window.matchMedia('(min-width: 1101px)') : null;
    var lastWheel = 0, travelled = 0, changed = false, lockedUntil = 0;
    root.addEventListener('wheel', function (e) {
      if (e.ctrlKey || (wide && !wide.matches) || slides.length < 2) return;
      var d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (e.deltaMode === 1) d *= 40; else if (e.deltaMode === 2) d *= 800;
      if (!d) return;
      e.preventDefault();
      var dir = d > 0 ? 1 : -1;
      var now = Date.now();
      if (now - lastWheel > 200) { travelled = 0; changed = false; }   // a new scroll gesture
      lastWheel = now;
      if (now < lockedUntil) return;
      // a trackpad sends a long run of small steps for one swipe: one change per swipe
      if (changed && Math.abs(d) < 50) return;
      travelled += d;
      if (Math.abs(travelled) < 30) return;
      travelled = 0; changed = true; lockedUntil = now + 450;
      show(current + dir);                               // show() wraps round at either end
    }, { passive: false });

    // pause the clip while the card is off screen
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) {
        onScreen = entries[entries.length - 1].isIntersecting;
        var v = video(current);
        if (!v) return;
        if (onScreen) play(current); else if (!v.paused) v.pause();
      }, { rootMargin: '200px 0px' }).observe(stage);
    }

    root.classList.add('is-ready', 'is-still');        // is-still: no fade for the first one
    show(start);
    requestAnimationFrame(function () { requestAnimationFrame(function () { root.classList.remove('is-still'); }); });
  });

  // "Say my name": the speaker button plays the recording.
  var button = document.querySelector('.pg-name__play');
  var audio = document.querySelector('.pg-name audio');
  if (button && audio) {
    var mark = function () { button.classList.toggle('is-playing', !audio.paused && !audio.ended); };
    button.addEventListener('click', function () {
      if (!audio.paused) { audio.pause(); audio.currentTime = 0; mark(); return; }
      audio.currentTime = 0;
      var p = audio.play();
      if (p && p.catch) p.catch(function () {});
    });
    ['play', 'playing', 'pause', 'ended'].forEach(function (ev) { audio.addEventListener(ev, mark); });
  }
})();
