import assert from "assert/strict";
import { spawnSync } from "child_process";
import crypto from "crypto";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import "./server.js";
import { env } from "./config/env.js";
import User from "./models/User.js";
import File from "./models/File.js";
import FileVersion from "./models/FileVersion.js";
import Folder from "./models/Folder.js";
import Share from "./models/Share.js";
import ActivityLog from "./models/ActivityLog.js";
import RevokedToken from "./models/RevokedToken.js";

const BASE = `http://127.0.0.1:${env.PORT}`;
const ORIGIN = env.CLIENT_URL.split(",")[0].trim();
let token;
let userId;
let otherUserId;
const usedTokens = [];
let failures = 0;

const call = async (path, method = "GET", body, headers = {}) => {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(body && { "Content-Type": "application/json" }),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Not JSON
  }
  return { status: res.status, body: parsed, headers: res.headers };
};

const check = async (name, fn) => {
  try {
    await fn();
    console.log(`   --> PASS: ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`   --> FAIL: ${name}: ${err.message.split("\n").slice(0, 4).join(" ")}`);
  }
};

const putObject = (url, content) => fetch(url, { method: "PUT", body: content });

const upload = async (name, content, { folder = null, mime = "text/plain" } = {}) => {
  const meta = {
    name,
    size: Buffer.byteLength(content),
    mime_type: mime,
    folder_id: folder,
    checksum_sha256: crypto.createHash("sha256").update(content).digest("hex"),
  };
  const { body } = await call("/api/files/request-upload-url", "POST", meta);
  assert.equal((await putObject(body.data.uploadUrl, content)).status, 200);
  const confirmed = await call("/api/files/confirm-upload", "POST", {
    ...meta,
    storage_key: body.data.storage_key,
  });
  assert.equal(confirmed.status, 201);
  return { ...confirmed.body.file, meta };
};

const uploadVersion = async (fileId, content) => {
  const size = Buffer.byteLength(content);
  const { body } = await call(`/api/files/${fileId}/versions/request-upload-url`, "POST", { size });
  assert.equal((await putObject(body.data.uploadUrl, content)).status, 200);
  return call(`/api/files/${fileId}/versions/confirm-upload`, "POST", {
    size,
    storage_key: body.data.storage_key,
  });
};

const readFile = async (fileId, version = "current") => {
  const { body } = await call(`/api/files/${fileId}/versions/${version}/download`);
  const res = await fetch(body.download_url);
  return res.status === 200 ? res.text() : `HTTP ${res.status}`;
};

const storageUsed = async () => (await User.findById(userId)).storage_used;

const createFolder = async (name, parent = null) =>
  (await call("/api/folders", "POST", { name, parent_id: parent })).body.folder;

const share = async (id, type, options = {}) =>
  (await call("/api/shares", "POST", { resource_id: id, resource_type: type, ...options })).body.share;

const as = (sessionToken) => ({ Authorization: `Bearer ${sessionToken}` });

const sessionStatus = async (sessionToken) =>
  (await call("/api/auth/me", "GET", null, as(sessionToken))).status;

const run = async () => {
  console.log("\nRUNNING SECURITY & BUG REGRESSION TESTS\n");
  await new Promise((resolve) => setTimeout(resolve, 1500));

  const email = `regression_${Date.now()}@example.com`;
  const registered = await call("/api/auth/register", "POST", {
    name: "Regression User",
    email,
    password: "Password123!",
  });
  token = registered.body.token;
  userId = registered.body.user.id;

  await check("only configured origins are allowed", async () => {
    const allowed = await call("/api/health", "GET", null, { Origin: ORIGIN });
    assert.equal(allowed.headers.get("access-control-allow-origin"), ORIGIN);
    for (const origin of ["https://other-site.vercel.app", "https://vercel.app.evil.com"]) {
      const res = await call("/api/health", "GET", null, { Origin: origin });
      assert.equal(res.status, 403);
      assert.equal(res.headers.get("access-control-allow-origin"), null);
    }
  });

  const requestUrl = async (size) =>
    (
      await call("/api/files/request-upload-url", "POST", {
        name: "x.txt",
        size,
        mime_type: "text/plain",
      })
    ).body.data.uploadUrl;

  await check("local storage rejects unsigned, altered, oversized and reused upload URLs", async () => {
    const unsigned = `${BASE}/api/files/storage/upload?key=users/regression/unsigned.txt`;
    assert.equal((await putObject(unsigned, "hello")).status, 403);

    const altered = new URL(await requestUrl(5));
    altered.searchParams.set("size", "5000");
    assert.equal((await putObject(altered, "hello")).status, 403);

    assert.equal((await putObject(await requestUrl(5), "more than five bytes")).status, 413);

    const url = await requestUrl(5);
    assert.equal((await putObject(url, "hello")).status, 200);
    assert.equal((await putObject(url, "again")).status, 409);
  });

  const folder = await createFolder("Shared");
  const subfolder = await createFolder("Nested", folder.id);
  const rootFile = await upload("report(1).txt", "quarterly numbers");
  const inFolder = await upload("inside.txt", "inside folder", { folder: folder.id });
  await upload("report(2).zip", "zip bytes", { mime: "application/zip" });

  await check("root listing contains only root items", async () => {
    const files = (await call("/api/files?folder_id=null")).body.files.map((f) => f.id);
    assert.ok(files.includes(rootFile.id) && !files.includes(inFolder.id));
    const folders = (await call("/api/folders?parent_id=null")).body.folders.map((f) => f.id);
    assert.ok(folders.includes(folder.id) && !folders.includes(subfolder.id));
  });

  await check("search is literal and combines with the type filter", async () => {
    const literal = await call(`/api/files?search=${encodeURIComponent("report(")}`);
    assert.equal(literal.status, 200);
    assert.equal(literal.body.files.length, 2);
    const archives = await call(`/api/files?search=${encodeURIComponent("report(")}&type=archives`);
    assert.deepEqual(archives.body.files.map((f) => f.name), ["report(2).zip"]);
    assert.equal((await call("/api/files?search=nomatch&type=documents")).body.files.length, 0);
  });

  await check("view-only links expose no file URL for non-previewable types", async () => {
    const link = await share(rootFile.id, "file", { permission: "view" });
    const { body } = await call(`/api/shares/access/${link.token}`);
    assert.equal(body.preview_url, null);
    for (const field of ["storage_key", "extracted_text", "checksum_sha256"]) {
      assert.ok(!(field in body.file), `${field} is exposed`);
    }
    assert.equal((await call(`/api/shares/access/${link.token}/download`)).status, 403);
  });

  await check("view-only links still preview images", async () => {
    const image = await upload("pic.png", "image bytes", { mime: "image/png" });
    const link = await share(image.id, "file", { permission: "view" });
    const { body } = await call(`/api/shares/access/${link.token}`);
    assert.equal(await (await fetch(body.preview_url)).text(), "image bytes");
  });

  await check("shared folder downloads work only for files in that folder", async () => {
    const link = await share(folder.id, "folder");
    const path = `/api/shares/access/${link.token}/download`;
    const ok = await call(path, "POST", { file_id: inFolder.id });
    assert.equal(ok.status, 200);
    assert.equal(await (await fetch(ok.body.download_url)).text(), "inside folder");
    assert.equal((await call(path, "POST", { file_id: rootFile.id })).status, 404);
    assert.equal((await call(path, "POST", { file_id: { $ne: null } })).status, 400);
    assert.equal((await call(path, "POST")).status, 400);
  });

  await check("duplicates survive version uploads and deletions of each other", async () => {
    const usedBefore = await storageUsed();
    const original = await upload("original.txt", "shared content");
    const copyRes = await call("/api/files/request-upload-url", "POST", {
      ...original.meta,
      name: "copy.txt",
      deduplicate: true,
    });
    const copy = copyRes.body.file;

    assert.equal((await uploadVersion(original.id, "original v2")).status, 201);
    const [, oldVersion] = (await call(`/api/files/${original.id}/versions`)).body.versions;
    assert.equal(
      (await call(`/api/files/${original.id}/versions/${oldVersion.id}`, "DELETE")).status,
      200
    );
    assert.equal(await readFile(copy.id), "shared content");

    // Both files can hold the same stored object in their history
    const second = await call("/api/files/request-upload-url", "POST", {
      ...original.meta,
      name: "copy2.txt",
      deduplicate: true,
    });
    assert.equal((await uploadVersion(copy.id, "copy v2")).status, 201);
    assert.equal((await uploadVersion(second.body.file.id, "copy2 v2")).status, 201);

    assert.equal((await call(`/api/files/${copy.id}/permanent`, "DELETE")).status, 200);
    const [, kept] = (await call(`/api/files/${second.body.file.id}/versions`)).body.versions;
    assert.equal(await readFile(second.body.file.id, kept.id), "shared content");

    for (const id of [second.body.file.id, original.id]) {
      assert.equal((await call(`/api/files/${id}/permanent`, "DELETE")).status, 200);
    }
    assert.equal(await storageUsed(), usedBefore);
  });

  await check("permanent folder delete succeeds and removes versions", async () => {
    const usedBefore = await storageUsed();
    const doomed = await createFolder("Doomed");
    const file = await upload("doomed.txt", "doomed v1", { folder: doomed.id });
    assert.equal((await uploadVersion(file.id, "doomed v2")).status, 201);
    assert.equal((await call(`/api/folders/${doomed.id}/permanent`, "DELETE")).status, 200);
    assert.equal(await FileVersion.countDocuments({ file_id: file.id }), 0);
    assert.equal(await storageUsed(), usedBefore);
  });

  await check("files cannot be placed in another user's folder", async () => {
    const link = await share(folder.id, "folder");
    const listed = async () =>
      (await call(`/api/shares/access/${link.token}`)).body.files.map((f) => f.name);

    const other = await call("/api/auth/register", "POST", {
      name: "Other User",
      email: `regression_other_${Date.now()}@example.com`,
      password: "Password123!",
    });
    otherUserId = other.body.user.id;
    const asOther = { Authorization: `Bearer ${other.body.token}` };

    // Ask for an upload URL without a folder, then name the victim's folder when confirming
    const meta = { name: "planted.txt", size: 7, mime_type: "text/plain" };
    const { body } = await call("/api/files/request-upload-url", "POST", meta, asOther);
    assert.equal((await putObject(body.data.uploadUrl, "planted")).status, 200);
    const planted = await call(
      "/api/files/confirm-upload",
      "POST",
      { ...meta, storage_key: body.data.storage_key, folder_id: folder.id },
      asOther
    );
    assert.equal(planted.status, 404);
    assert.equal(await File.countDocuments({ owner_id: otherUserId }), 0);
    assert.equal((await User.findById(otherUserId)).storage_used, 0);

    // Nor can another user's object be claimed by walking up from one's own prefix
    const sneaky = inFolder.storage_key.replace(userId, `${otherUserId}/../${userId}`);
    assert.equal(
      (await call("/api/files/confirm-upload", "POST", { ...meta, storage_key: sneaky }, asOther)).status,
      403
    );

    // A record planted before the fix must not show on the public page either
    await File.create({
      name: "old-planted.txt",
      original_name: "old-planted.txt",
      size: 7,
      storage_key: `users/${otherUserId}/old-planted.txt`,
      folder_id: folder.id,
      owner_id: otherUserId,
    });
    assert.deepEqual(await listed(), ["inside.txt"]);
  });

  // Upload `count` objects first, so a test can then send only the confirmations in parallel
  const prepareUploads = (count, size, path = "/api/files/request-upload-url") =>
    Promise.all(
      Array.from({ length: count }, async (_, i) => {
        const meta = { name: `parallel${i}.txt`, size, mime_type: "text/plain" };
        const { body } = await call(path, "POST", meta);
        assert.equal((await putObject(body.data.uploadUrl, "x".repeat(size))).status, 200);
        return { ...meta, storage_key: body.data.storage_key };
      })
    );
  const confirmAll = async (uploads, path = "/api/files/confirm-upload") =>
    (await Promise.all(uploads.map((u) => call(path, "POST", u)))).map((r) => r.status);

  await check("parallel uploads are all counted", async () => {
    const usedBefore = await storageUsed();
    const statuses = await confirmAll(await prepareUploads(10, 100));
    assert.deepEqual(statuses, Array(10).fill(201));
    assert.equal((await storageUsed()) - usedBefore, 1000);
  });

  await check("parallel uploads cannot exceed the quota", async () => {
    const usedBefore = await storageUsed();
    const uploads = await prepareUploads(10, 100);
    await User.updateOne({ _id: userId }, { storage_limit: usedBefore + 350 }); // room for 3
    try {
      const statuses = await confirmAll(uploads);
      assert.equal(statuses.filter((s) => s === 201).length, 3);
      assert.equal(statuses.filter((s) => s === 400).length, 7);
      assert.equal((await storageUsed()) - usedBefore, 300);
    } finally {
      await User.updateOne({ _id: userId }, { storage_limit: env.DEFAULT_STORAGE_LIMIT });
    }
  });

  await check("a failed save gives the reserved space back", async () => {
    const usedBefore = await storageUsed();
    const [pending] = await prepareUploads(1, 100);
    const tooLong = { ...pending, name: `${"n".repeat(300)}.txt` }; // the File model allows 255
    assert.deepEqual(await confirmAll([tooLong]), [400]);
    assert.equal(await storageUsed(), usedBefore);
  });

  await check("new and restored versions respect the quota", async () => {
    const file = await upload("versions.txt", "v".repeat(100));
    const path = `/api/files/${file.id}/versions`;
    assert.equal((await uploadVersion(file.id, "w".repeat(100))).status, 201);
    const [, oldVersion] = (await call(path)).body.versions;
    const usedBefore = await storageUsed();

    const [pending] = await prepareUploads(1, 100, `${path}/request-upload-url`);
    await User.updateOne({ _id: userId }, { storage_limit: usedBefore + 50 });
    try {
      assert.deepEqual(await confirmAll([pending], `${path}/confirm-upload`), [400]);
      assert.equal((await call(`${path}/${oldVersion.id}/restore`, "POST")).status, 400);
      assert.equal(await storageUsed(), usedBefore);
      assert.equal((await call(path)).body.versions.length, 2); // nothing was archived
    } finally {
      await User.updateOne({ _id: userId }, { storage_limit: env.DEFAULT_STORAGE_LIMIT });
    }

    assert.equal((await call(`${path}/${oldVersion.id}/restore`, "POST")).status, 200);
    assert.equal((await storageUsed()) - usedBefore, 100);
  });

  await check("an upload can be confirmed only once", async () => {
    const usedBefore = await storageUsed();
    const [pending] = await prepareUploads(1, 100);
    const parallel = await confirmAll(Array(5).fill(pending));
    assert.deepEqual(parallel.sort(), [201, 409, 409, 409, 409]);
    assert.deepEqual(await confirmAll([pending]), [409]);
    assert.equal(await File.countDocuments({ storage_key: pending.storage_key }), 1);

    // The same holds for versions, and a file's own upload can't be reused as a version
    const file = await File.findOne({ storage_key: pending.storage_key });
    const path = `/api/files/${file.id}/versions`;
    const [version] = await prepareUploads(1, 100, `${path}/request-upload-url`);
    const versions = await confirmAll(Array(5).fill(version), `${path}/confirm-upload`);
    assert.deepEqual(versions.sort(), [201, 409, 409, 409, 409]);
    assert.deepEqual(await confirmAll([pending], `${path}/confirm-upload`), [409]);
    assert.equal((await call(path)).body.versions.length, 2);
    assert.equal((await storageUsed()) - usedBefore, 200);
  });

  await check("an old upload cannot be confirmed again after its claim expired", async () => {
    const [pending] = await prepareUploads(1, 100);
    assert.deepEqual(await confirmAll([pending]), [201]);
    const claims = mongoose.connection.collection("uploadclaims");
    assert.equal((await claims.deleteOne({ _id: pending.storage_key })).deletedCount, 1);
    assert.deepEqual(await confirmAll([pending]), [409]);
  });

  await check("an upload can be confirmed again if saving it failed", async () => {
    const [pending] = await prepareUploads(1, 100);
    const tooLong = { ...pending, name: `${"n".repeat(300)}.txt` };
    assert.deepEqual(await confirmAll([tooLong]), [400]);
    assert.deepEqual(await confirmAll([pending]), [201]);
  });

  const listIds = async (type, parent) => {
    const filter = type === "files" ? "folder_id" : "parent_id";
    return (await call(`/api/${type}?${filter}=${parent}`)).body[type].map((item) => item.id);
  };

  await check("items restored from a trashed folder stay reachable", async () => {
    const parent = await createFolder("Parent");
    const child = await createFolder("Child", parent.id);
    const grandchild = await createFolder("Grandchild", child.id);
    const file = await upload("restored.txt", "restored alone", { folder: parent.id });
    const deepFile = await upload("deep.txt", "restored with its folder", { folder: grandchild.id });
    assert.equal((await call(`/api/folders/${parent.id}`, "DELETE")).status, 200);

    assert.equal((await call(`/api/files/${file.id}/restore`, "POST")).status, 200);
    assert.equal((await call(`/api/folders/${child.id}/restore`, "POST")).status, 200);
    assert.ok((await listIds("files", "null")).includes(file.id), "file is not in the root");
    assert.ok((await listIds("folders", "null")).includes(child.id), "folder is not in the root");
    const { breadcrumbs } = (await call(`/api/folders/${grandchild.id}`)).body;
    assert.deepEqual(breadcrumbs.map((b) => b.name), ["Child"]);

    // Deleting the old parent for good must not take the restored items with it
    assert.equal((await call(`/api/folders/${parent.id}/permanent`, "DELETE")).status, 200);
    assert.equal(await readFile(file.id), "restored alone");
    assert.equal(await readFile(deepFile.id), "restored with its folder");
    assert.deepEqual(await listIds("files", grandchild.id), [deepFile.id]);
  });

  await check("a file returns to its folder if the folder still exists", async () => {
    const home = await createFolder("Home");
    const file = await upload("home.txt", "home", { folder: home.id });
    assert.equal((await call(`/api/files/${file.id}`, "DELETE")).status, 200);
    assert.equal((await call(`/api/files/${file.id}/restore`, "POST")).status, 200);
    assert.deepEqual(await listIds("files", home.id), [file.id]);

    // Trashed first, and its folder deleted for good before it is restored
    const nested = await upload("nested.txt", "nested", { folder: home.id });
    await File.updateOne({ _id: nested.id }, { is_trashed: true });
    await Folder.deleteOne({ _id: home.id });
    assert.equal((await call(`/api/files/${nested.id}/restore`, "POST")).status, 200);
    assert.ok((await listIds("files", "null")).includes(nested.id));
  });

  const login = async (password) => {
    const res = await call("/api/auth/login", "POST", { email, password });
    assert.equal(res.status, 200);
    assert.ok(!("token_version" in res.body.user), "token_version is exposed");
    usedTokens.push(res.body.token);
    return res.body.token;
  };

  await check("logging out ends that session and no other", async () => {
    const [phone, laptop] = [await login("Password123!"), await login("Password123!")];
    assert.equal(await sessionStatus(phone), 200);
    assert.equal((await call("/api/auth/logout", "POST", null, as(phone))).status, 200);
    assert.equal(await sessionStatus(phone), 401);
    assert.equal(await sessionStatus(laptop), 200);

    // The browser sends the token as a cookie
    const asCookie = { Cookie: `token=${laptop}`, Authorization: "" };
    assert.equal((await call("/api/auth/logout", "POST", null, asCookie)).status, 200);
    assert.equal(await sessionStatus(laptop), 401);

    // Logging out twice, with a broken token or without one still works
    for (const old of [phone, "broken"]) {
      assert.equal((await call("/api/auth/logout", "POST", null, as(old))).status, 200);
    }
    assert.equal((await call("/api/auth/logout", "POST", null, { Authorization: "" })).status, 200);
  });

  await check("a password reset ends every earlier session", async () => {
    // Logins from before this check existed have no version in the token
    const legacy = jwt.sign({ id: userId }, env.JWT_SECRET, { expiresIn: "7d" });
    const before = token;
    assert.equal(await sessionStatus(legacy), 200);
    assert.equal(await sessionStatus(before), 200);

    const user = await User.findById(userId);
    const resetToken = user.generateResetPasswordToken();
    await user.save({ validateBeforeSave: false });
    const reset = await call(`/api/auth/reset-password/${resetToken}`, "POST", {
      password: "NewPassword456!",
    });
    assert.equal(reset.status, 200);
    token = reset.body.token; // the rest of the run, and the cleanup, use the new session

    assert.equal(await sessionStatus(before), 401);
    assert.equal(await sessionStatus(legacy), 401);
    assert.equal(await sessionStatus(token), 200);
    assert.equal(await sessionStatus(await login("NewPassword456!")), 200);
  });

  await check("the server never signs logins with a secret from the repository", async () => {
    const start = (NODE_ENV, JWT_SECRET) => {
      const script = 'import("./config/env.js").then(({ env }) => console.log(env.JWT_SECRET))';
      const child = spawnSync(process.execPath, ["-e", script], {
        env: { ...process.env, NODE_ENV, JWT_SECRET },
        encoding: "utf8",
      });
      return child.status === 0 ? child.stdout.trim() : "refused";
    };
    const publicSecrets = [
      "",
      "xenodrive_dev_secret_key_change_in_prod",
      "replace_with_a_secure_64_character_hex_secret_in_production",
    ];
    for (const secret of publicSecrets) {
      assert.equal(start("production", secret), "refused");
      assert.match(start("development", secret), /^[0-9a-f]{64}$/);
    }
    assert.equal(start("production", "a-private-secret"), "a-private-secret");
  });

  await check("share password guessing is limited", async () => {
    const link = await share(inFolder.id, "file", { password: "correct horse" });
    const path = `/api/shares/access/${link.token}`;
    for (let i = 0; i < 25; i++) assert.equal((await call(path)).status, 401);
    for (let i = 0; i < 20; i++) {
      assert.equal((await call(path, "POST", { password: `guess${i}` })).status, 401);
    }
    assert.equal((await call(path, "POST", { password: "guess" })).status, 429);
  });
};

try {
  await run();
} catch (err) {
  failures += 1;
  console.error(`   --> FAIL: test run stopped: ${err.stack}`);
} finally {
  if (userId) {
    // Delete through the API first, so stored objects are removed too
    await call("/api/trash/empty", "POST");
    for (const f of await File.find({ owner_id: userId })) {
      await call(`/api/files/${f._id}/permanent`, "DELETE");
    }
    await Promise.all([
      User.deleteOne({ _id: userId }),
      Folder.deleteMany({ owner_id: userId }),
      Share.deleteMany({ owner_id: userId }),
      ActivityLog.deleteMany({ user_id: userId }),
      RevokedToken.deleteMany({
        _id: { $in: usedTokens.map((t) => crypto.createHash("sha256").update(t).digest("hex")) },
      }),
    ]);
  }
  if (otherUserId) {
    await Promise.all([
      User.deleteOne({ _id: otherUserId }),
      File.deleteMany({ owner_id: otherUserId }),
      ActivityLog.deleteMany({ user_id: otherUserId }),
    ]);
  }
  console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL REGRESSION CHECKS PASSED");
  process.exit(failures ? 1 : 0);
}
