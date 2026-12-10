(function (root) {
  "use strict";
  var content = root.PLANNEForumContent;
  var client, config, editor, session = null, generation = 0;
  var busy = false, loading = false, unlocked = false, uncertain = false, parent = null, draftToken = null;
  var files = [], previews = [], roots = [], rootOffset = 0, moreRoots = false;
  var children = new Map(), cards = new Map(), objectUrls = new Set();
  var demoPosts = [], demoFiles = new Map();
  var BUCKET = "forum-attachments", PAGE_SIZE = 10, REPLY_SIZE = 20;
  function byId(id) { return root.document.getElementById(id); }
  function element(tag, className, text) {
    var node = root.document.createElement(tag); if (className) { node.className = className; }
    if (text !== undefined) { node.textContent = text; } return node;
  }
  function button(text, action, className) {
    var node = element("button", className || "ghost-button", text); node.type = "button";
    node.addEventListener("click", action); return node;
  }
  function message(text, error) {
    var node = byId("forumStatus"); node.textContent = text || ""; node.classList.toggle("is-error", !!error);
  }
  function uuid() { return root.crypto.randomUUID(); }
  function trackUrl(blob) { var url = root.URL.createObjectURL(blob); objectUrls.add(url); return url; }
  function revoke(url) { root.URL.revokeObjectURL(url); objectUrls.delete(url); }
  function controls() {
    byId("forumSubmitButton").disabled = !session || busy || loading;
    byId("forumFiles").disabled = !session || busy || uncertain;
    byId("forumCancelReply").disabled = busy || uncertain;
    byId("forumDraftNotice").hidden = !uncertain;
    editor.enable(!!session && !busy && !uncertain);
    byId("forumSubmitButton").textContent = busy ? "Publicando…" : parent ? "Publicar respuesta" : config.buttonLabel;
    byId("forumIdentity").textContent = session ? "Publicando como: " + (session.demo ? "[Demo] " : "") + session.username : "Inicie sesión para participar.";
    byId("forumGate").hidden = unlocked;
    byId("forumFeed").hidden = !unlocked;
    byId("forumLoadMore").hidden = !unlocked || !moreRoots;
    byId("forumLoadMore").disabled = loading || busy;
    byId("forumReplyTarget").hidden = !parent;
    byId("forumReplyLabel").textContent = parent ? "Respondiendo a " + parent.display_name : "";
    byId("forumDemoNotice").hidden = !session || !session.demo;
  }
  function moveHome() {
    byId("forumComposerHome").appendChild(byId("forumForm")); parent = null;
  }
  function clearFiles() {
    previews.forEach(revoke); previews = []; files = [];
    byId("forumFiles").value = ""; byId("forumSelectedFiles").replaceChildren();
  }
  function reset() {
    generation += 1; session = null; busy = false; loading = false; unlocked = false; uncertain = false;
    draftToken = null; roots = []; rootOffset = 0; moreRoots = false; children.clear(); cards.clear();
    demoPosts = []; demoFiles.clear(); objectUrls.forEach(function (url) { root.URL.revokeObjectURL(url); }); objectUrls.clear();
    if (!editor) { return; }
    moveHome(); clearFiles(); editor.setText(""); byId("commentList").replaceChildren(); message(""); controls();
  }
  function cancelReply() { if (busy || uncertain) { return; } moveHome(); controls(); }
  function selectReply(post, host) {
    if (busy || uncertain || !session || !unlocked) { return; }
    parent = post; host.appendChild(byId("forumForm")); controls(); editor.focus();
  }
  function showSelectedFiles() {
    previews.forEach(revoke); previews = []; byId("forumSelectedFiles").replaceChildren();
    files.forEach(function (entry, index) {
      var item = element("li", "forum-file-selection");
      if (entry.info.mime_type.startsWith("image/")) {
        var image = element("img"); image.alt = "Vista previa de " + entry.info.file_name;
        var url = trackUrl(entry.file); previews.push(url); image.src = url; item.appendChild(image);
      }
      item.appendChild(element("span", "", entry.info.file_name + " · " + Math.ceil(entry.file.size / 1024) + " KB"));
      var remove = button("Quitar", function () {
        if (busy || uncertain) { return; } files.splice(index, 1); showSelectedFiles();
      }); remove.setAttribute("aria-label", "Quitar " + entry.info.file_name); item.appendChild(remove);
      byId("forumSelectedFiles").appendChild(item);
    });
  }
  function addFiles(event) {
    if (busy || uncertain) { return; }
    try {
      var added = Array.from(event.target.files).map(function (file) { return {file: file, info: content.fileInfo(file)}; });
      if (files.length + added.length > 5) { throw new Error("Puede adjuntar hasta 5 archivos por publicación."); }
      files = files.concat(added); showSelectedFiles(); message("");
    } catch (error) { message(error.message, true); }
    event.target.value = "";
  }
  async function attachmentBlob(file) {
    if (session && session.demo) { return demoFiles.get(file.storage_path); }
    var result = await client.storage.from(BUCKET).download(file.storage_path);
    if (result.error || !result.data) { throw new Error("No se pudo descargar el archivo. Intente de nuevo."); }
    return result.data;
  }
  function attachments(post, host, token) {
    (post.forum_attachments || []).forEach(function (file) {
      var item = element("div", "forum-attachment"); var imageUrl = null;
      var download = button(file.file_name + " · " + Math.ceil(file.size_bytes / 1024) + " KB", async function () {
        if (token !== generation) { return; } download.disabled = true;
        try {
          var blob = await attachmentBlob(file); if (token !== generation) { return; }
          // Documents download as files; participant HTML is never opened inline.
          var url = trackUrl(new Blob([blob], {type: "application/octet-stream"}));
          var link = element("a"); link.href = url; link.download = file.file_name;
          root.document.body.appendChild(link); link.click(); link.remove();
          root.setTimeout(function () { revoke(url); }, 60000);
        } catch (error) { if (token === generation) { message(error.message, true); } }
        finally { download.disabled = false; }
      }, "forum-download"); item.appendChild(download);
      if (["image/jpeg", "image/png", "image/webp"].includes(file.mime_type)) {
        var show = button("Ver imagen", async function () {
          if (imageUrl) {
            item.querySelector("img").remove(); revoke(imageUrl); imageUrl = null; show.textContent = "Ver imagen"; return;
          }
          show.disabled = true;
          try {
            var blob = await attachmentBlob(file); if (token !== generation) { return; }
            imageUrl = trackUrl(new Blob([blob], {type: file.mime_type}));
            var image = element("img", "forum-image"); image.src = imageUrl; image.alt = file.file_name;
            item.appendChild(image); show.textContent = "Ocultar imagen";
          } catch (error) { if (token === generation) { message(error.message, true); } }
          finally { show.disabled = false; }
        }); item.appendChild(show);
      }
      host.appendChild(item);
    });
  }
  function card(post, depth, token) {
    var node = element("article", "comment-card"), header = element("header");
    node.dataset.postId = post.id;
    header.appendChild(element("strong", "", post.display_name));
    var time = element("time"); time.dateTime = post.created_at;
    time.textContent = new Date(post.created_at).toLocaleString("es-CR", {dateStyle: "medium", timeStyle: "short"});
    header.appendChild(time); node.appendChild(header);
    var body = element("div", "forum-message"); content.renderContent(body, post.content, post.rich_content); node.appendChild(body);
    attachments(post, node, token);
    var actions = element("div", "forum-actions"), replyHost = element("div", "forum-reply-composer");
    actions.appendChild(button("Responder", function () { selectReply(post, replyHost); }));
    var replies = element("div", "forum-replies"); replies.hidden = true;
    if (depth >= 2) { replies.classList.add("forum-replies-flat"); }
    var toggle = button("Ver respuestas", async function () {
      if (token !== generation) { return; }
      replies.hidden = !replies.hidden; toggle.textContent = replies.hidden ? "Ver respuestas" : "Ocultar respuestas";
      if (!replies.hidden && !children.has(post.id)) { await loadReplies(post, depth, token, true); }
    }); actions.appendChild(toggle);
    node.appendChild(actions); node.appendChild(replyHost); node.appendChild(replies);
    cards.set(post.id, {replies: replies, toggle: toggle, depth: depth, post: post}); return node;
  }
  async function queryPosts(parentId, offset, count) {
    if (session.demo) {
      var list = demoPosts.filter(function (post) { return post.parent_id === parentId; });
      list.sort(function (a, b) { return parentId ? a.created_at.localeCompare(b.created_at) : b.created_at.localeCompare(a.created_at); });
      return list.slice(offset, offset + count);
    }
    var result = await client.rpc("forum_list", {p_parent_id: parentId, p_offset: offset, p_limit: count});
    if (result.error) { throw new Error("No se pudo cargar el foro. Use Actualizar para reintentar."); }
    return result.data || [];
  }
  async function loadReplies(post, depth, token, fresh) {
    var target = cards.get(post.id); if (!target) { return; }
    var previous = children.get(post.id);
    var state = fresh ? {rows: [], loading: false} : children.get(post.id);
    if (!state || state.loading) { return; } state.loading = true; children.set(post.id, state);
    target.toggle.disabled = true;
    try {
      var page = await queryPosts(post.id, state.rows.length, REPLY_SIZE + 1);
      if (token !== generation || cards.get(post.id) !== target || children.get(post.id) !== state) { return; }
      if (fresh) {
        // Recreated child cards must not inherit caches belonging to detached DOM.
        var pending = previous ? previous.rows.slice() : [];
        while (pending.length) {
          var old = pending.pop(), descendants = children.get(old.id);
          if (descendants) { pending = pending.concat(descendants.rows); }
          children.delete(old.id); cards.delete(old.id);
        }
        target.replies.replaceChildren();
      }
      var previousMore = target.replies.querySelector(":scope > .forum-more-replies"); if (previousMore) { previousMore.remove(); }
      page.slice(0, REPLY_SIZE).forEach(function (reply) {
        if (!state.rows.some(function (row) { return row.id === reply.id; })) {
          state.rows.push(reply); target.replies.appendChild(card(reply, depth + 1, token));
        }
      });
      if (!state.rows.length) { target.replies.appendChild(element("p", "empty-state", "Todavía no hay respuestas.")); }
      if (page.length > REPLY_SIZE) {
        target.replies.appendChild(button("Ver más respuestas", function () { loadReplies(post, depth, token, false); }, "ghost-button forum-more-replies"));
      }
    } catch (error) { if (token === generation) { children.delete(post.id); message(error.message, true); } }
    finally { state.loading = false; target.toggle.disabled = false; }
  }
  async function refresh(fresh) {
    if (!session || !unlocked || loading || busy) { return; }
    var token = generation; loading = true; controls();
    try {
      var page = await queryPosts(null, fresh ? 0 : rootOffset, PAGE_SIZE + 1);
      if (token !== generation) { return; }
      if (fresh) {
        moveHome(); roots = []; rootOffset = 0; children.clear(); cards.clear();
        objectUrls.forEach(function (url) { if (!previews.includes(url)) { revoke(url); } });
        byId("commentList").replaceChildren();
      }
      page.slice(0, PAGE_SIZE).forEach(function (post) {
        if (!roots.some(function (row) { return row.id === post.id; })) { roots.push(post); byId("commentList").appendChild(card(post, 0, token)); }
      });
      rootOffset += Math.min(page.length, PAGE_SIZE); moreRoots = page.length > PAGE_SIZE;
      if (!roots.length) { byId("commentList").appendChild(element("p", "empty-state", "Todavía no hay publicaciones.")); }
    } catch (error) { if (token === generation) { message(error.message, true); } }
    finally { if (token === generation) { loading = false; controls(); } }
  }
  async function checkAccess() {
    if (!session || loading || busy) { return; }
    var token = generation; loading = true; controls();
    try {
      if (session.demo) { unlocked = false; }
      else {
        var result = await client.rpc("forum_has_contributed");
        if (token !== generation) { return; }
        if (result.error) { throw new Error("El foro no está disponible todavía. Puede reintentar con Actualizar."); }
        unlocked = result.data === true;
      }
      loading = false; controls(); if (unlocked) { await refresh(true); }
    } catch (error) { if (token === generation) { loading = false; controls(); message(error.message, true); } }
  }
  async function setSession(value) {
    if (!editor) { return; }
    if (session && value && session.user.id === value.user.id && session.demo === value.demo) { return; }
    reset(); if (!value || !value.user) { return; } session = value;
    await checkAccess();
  }
  async function submit(event) {
    event.preventDefault(); if (!session || busy || loading) { return; }
    var delta = JSON.parse(JSON.stringify(editor.getContents())), text = editor.getText().trim();
    if (!content.validDocument(delta, text)) { message("Escriba un aporte de 1 a 10 000 caracteres con los formatos permitidos.", true); editor.focus(); return; }
    var token = generation, owner = session.user.id, replyTo = parent, selected = files.slice();
    var clientToken = draftToken || uuid(); draftToken = clientToken; busy = true; controls(); message("Guardando su aporte…");
    var uploads = [];
    try {
      for (var index = 0; index < selected.length; index += 1) {
        var entry = selected[index]; if (token !== generation) { return; }
        if (!entry.path) {
          entry.path = owner + "/" + clientToken + "/" + uuid() + "." + entry.info.extension;
          if (session.demo) { demoFiles.set(entry.path, entry.file); }
          else {
            var result = await client.storage.from(BUCKET).upload(entry.path, entry.file, {contentType: entry.info.mime_type, upsert: false});
            if (result.error) { entry.path = null; throw new Error("No se pudo subir un archivo. Su texto se conserva; puede reintentar."); }
          }
        }
        uploads.push(Object.assign({storage_path: entry.path}, entry.info));
      }
      if (token !== generation) { return; }
      var postId;
      if (session.demo) {
        postId = uuid(); demoPosts.push({id: postId, user_id: owner, display_name: "[Demo] " + session.username,
          content: text, rich_content: delta, parent_id: replyTo ? replyTo.id : null, created_at: new Date().toISOString(), forum_attachments: uploads});
      } else {
        uncertain = true;
        var response = await client.rpc("forum_publish", {p_content: text, p_rich_content: delta, p_parent_id: replyTo ? replyTo.id : null,
          p_uploads: uploads, p_client_token: clientToken});
        if (token !== generation) { return; }
        if (response.error) { throw new Error("No se pudo confirmar la publicación. Su texto se conserva; reintente para recuperar la misma solicitud."); }
        postId = response.data;
      }
      unlocked = true; uncertain = false; editor.setText(""); clearFiles(); draftToken = null; moveHome(); busy = false; controls();
      if (replyTo && cards.has(replyTo.id)) {
        var replyCard = cards.get(replyTo.id); replyCard.replies.hidden = false; replyCard.toggle.textContent = "Ocultar respuestas";
        await loadReplies(replyTo, replyCard.depth, token, true);
      } else { await refresh(true); }
      if (token === generation) { message(session.demo ? "Aporte simulado. No se guardó en Supabase." : "Su aporte fue publicado. La conversación está desbloqueada."); }
    } catch (error) { if (token === generation) { message(error.message, true); } }
    finally { if (token === generation) { busy = false; controls(); } }
  }
  function init(options) {
    client = options.client; config = options.config;
    byId("forumTitle").textContent = config.title; byId("forumDescription").textContent = config.description;
    byId("forumNotice").textContent = config.notice;
    editor = new root.Quill("#forumEditor", {theme: "snow", placeholder: config.commentPrompt,
      formats: ["bold", "italic", "underline", "list", "link"],
      modules: {toolbar: [["bold", "italic", "underline"], [{list: "ordered"}, {list: "bullet"}], ["link", "clean"]]}});
    var input = byId("forumEditor").querySelector(".ql-editor");
    input.setAttribute("role", "textbox"); input.setAttribute("aria-label", "Comentario"); input.setAttribute("aria-multiline", "true");
    [[".ql-bold", "Negrita"], [".ql-italic", "Cursiva"], [".ql-underline", "Subrayado"],
      [".ql-list[value='ordered']", "Lista numerada"], [".ql-list[value='bullet']", "Lista con viñetas"],
      [".ql-link", "Enlace"], [".ql-clean", "Quitar formato"]].forEach(function (item) {
        var control = byId("forumForm").querySelector(item[0]); control.setAttribute("aria-label", item[1]); control.title = item[1];
      });
    editor.on("text-change", function () {
      byId("forumCharacterCount").textContent = editor.getText().trim().length + " / 10 000 caracteres";
    });
    byId("forumForm").addEventListener("submit", submit); byId("forumFiles").addEventListener("change", addFiles);
    byId("forumCancelReply").addEventListener("click", cancelReply);
    byId("forumRefresh").addEventListener("click", function () {
      if (!session || loading || busy || uncertain) { return; }
      if (unlocked) { refresh(true); }
      else { checkAccess(); }
    });
    byId("forumLoadMore").addEventListener("click", function () { refresh(false); });
    byId("forumNewDraft").addEventListener("click", function () {
      if (!busy) { draftToken = null; uncertain = false; files.forEach(function (entry) { entry.path = null; }); controls(); }
    });
    reset();
  }
  root.PLANNEForum = {init: init, setSession: setSession, reset: reset};
})(window);
