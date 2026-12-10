(function (root) {
  "use strict";
  var MAX_LENGTH = 10000;
  var TYPES = {
    "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp",
    "application/pdf": "pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
    "text/plain": "txt"
  };
  function safeUrl(value) {
    if (typeof value !== "string" || value.length > 2048) { return null; }
    try {
      var url = new URL(value);
      return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.href : null;
    } catch (_) { return null; }
  }
  function documentText(document) {
    return document.ops.map(function (op) { return op.insert; }).join("").trim();
  }
  function validDocument(document, content) {
    if (!document || Object.keys(document).length !== 1 || !Array.isArray(document.ops)
      || document.ops.length < 1 || document.ops.length > 2000) { return false; }
    var valid = document.ops.every(function (op) {
      if (!op || typeof op.insert !== "string" || Object.keys(op).some(function (key) { return key !== "insert" && key !== "attributes"; })) { return false; }
      var attrs = op.attributes === undefined ? {} : op.attributes;
      if (!attrs) { return false; }
      if (typeof attrs !== "object" || Array.isArray(attrs)) { return false; }
      return Object.keys(attrs).every(function (key) {
        if (["bold", "italic", "underline"].includes(key)) { return typeof attrs[key] === "boolean"; }
        if (key === "list") { return ["ordered", "bullet"].includes(attrs[key]); }
        return key === "link" && !!safeUrl(attrs[key]);
      });
    });
    return valid && documentText(document) === content && content.length > 0 && content.length <= MAX_LENGTH;
  }
  function renderContent(container, content, document) {
    // Messages are data, never participant HTML. Legacy plain text stays readable.
    if (!validDocument(document, content)) { container.textContent = content; return; }
    var line = root.document.createElement("p"), list = null;
    function finish(attrs) {
      if (attrs.list) {
        var tag = attrs.list === "ordered" ? "OL" : "UL";
        if (!list || list.tagName !== tag) { list = root.document.createElement(tag); container.appendChild(list); }
        var item = root.document.createElement("li");
        while (line.firstChild) { item.appendChild(line.firstChild); }
        list.appendChild(item);
      } else {
        list = null;
        if (!line.firstChild) { line.appendChild(root.document.createElement("br")); }
        container.appendChild(line);
      }
      line = root.document.createElement("p");
    }
    document.ops.forEach(function (op) {
      var attrs = op.attributes || {};
      op.insert.split("\n").forEach(function (part, index, parts) {
        if (part) {
          var node = root.document.createTextNode(part);
          [["bold", "strong"], ["italic", "em"], ["underline", "u"]].forEach(function (format) {
            if (attrs[format[0]]) { var wrapper = root.document.createElement(format[1]); wrapper.appendChild(node); node = wrapper; }
          });
          if (attrs.link && safeUrl(attrs.link)) {
            var link = root.document.createElement("a"); link.href = safeUrl(attrs.link);
            link.target = "_blank"; link.rel = "noopener noreferrer"; link.appendChild(node); node = link;
          }
          line.appendChild(node);
        }
        if (index < parts.length - 1) { finish(attrs); }
      });
    });
    if (line.firstChild) { finish({}); }
  }
  function fileInfo(file) {
    var type = file.type;
    var extension = (file.name.match(/[.]([a-z0-9]+)$/i) || [])[1];
    extension = extension ? extension.toLowerCase() : "";
    if (!type || type === "application/octet-stream") {
      type = Object.keys(TYPES).find(function (mime) { return TYPES[mime] === (extension === "jpeg" ? "jpg" : extension); });
    }
    if (!TYPES[type]) { throw new Error("Use imágenes JPG, PNG o WebP, PDF, DOCX, XLSX, PPTX o TXT."); }
    if (TYPES[type] !== (extension === "jpeg" ? "jpg" : extension)) { throw new Error("La extensión del archivo debe coincidir con su tipo."); }
    if (!file.size || file.size > 10 * 1024 * 1024) { throw new Error("Cada archivo debe ocupar entre 1 byte y 10 MB."); }
    return { mime_type: type, extension: TYPES[type], file_name: file.name.replace(/[\u0000-\u001f\u007f/\\]/g, "_").slice(0, 180), size_bytes: file.size };
  }
  root.PLANNEForumContent = { safeUrl: safeUrl, validDocument: validDocument, renderContent: renderContent,
    documentText: documentText, fileInfo: fileInfo, maxLength: MAX_LENGTH };
})(globalThis);
