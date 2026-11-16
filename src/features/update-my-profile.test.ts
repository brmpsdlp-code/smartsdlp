import assert from "node:assert/strict";

process.env.DATABASE_URL =
  process.env.DATABASE_URL || "mysql://root:password@127.0.0.1:3306/smartsdlp";

import { __setMockSessionForTest } from "@/lib/active-session";
import { updateMyProfile } from "./users/actions";
import { prisma } from "@/lib/prisma";

async function main() {
  // Helper set mock session
  function setSession(user: {
    id: string;
    name: string;
    email: string;
    role: string;
    mustChangePassword: boolean;
    isActive: boolean;
  } | null) {
    if (!user) {
      __setMockSessionForTest(null);
    } else {
      __setMockSessionForTest({
        user,
        session: { id: `sess-${user.id}`, userId: user.id },
      });
    }
  }

  // Simpan method asli prisma.user.update
  const originalUpdate = prisma.user.update;
  let capturedArgs: any = null;

  try {
    // Mock prisma.user.update untuk unit testing
    (prisma.user as any).update = async (args: any) => {
      capturedArgs = args;
      return { id: args.where.id, name: args.data.name };
    };

    // ==============================================================================
    // 1. Request tidak terautentikasi (tanpa sesi) harus ditolak
    // ==============================================================================
    setSession(null);
    const unauthRes = await updateMyProfile({ name: "Nama Baru" });
    assert.equal(unauthRes.success, false, "Request tanpa sesi harus gagal");
    assert.match(
      unauthRes.error ?? "",
      /Sesi tidak valid atau akun tidak aktif/,
      "Pesan error harus tentang sesi tidak valid",
    );

    // ==============================================================================
    // 2. User dengan mustChangePassword = true harus ditolak
    // ==============================================================================
    setSession({
      id: "u-must-change",
      name: "Pengguna Baru",
      email: "baru@pertanian.go.id",
      role: "USER",
      mustChangePassword: true,
      isActive: true,
    });
    const mustChangeRes = await updateMyProfile({ name: "Nama Baru" });
    assert.equal(mustChangeRes.success, false, "User mustChangePassword harus ditolak");
    assert.match(
      mustChangeRes.error ?? "",
      /Wajib ganti kata sandi terlebih dahulu/,
      "Pesan error harus tentang wajib ganti kata sandi",
    );

    // ==============================================================================
    // 3. Nama kosong atau hanya spasi harus ditolak
    // ==============================================================================
    setSession({
      id: "pj-1",
      name: "PJ Budi",
      email: "pj.budi@pertanian.go.id",
      role: "USER",
      mustChangePassword: false,
      isActive: true,
    });

    const emptyNameRes = await updateMyProfile({ name: "" });
    assert.equal(emptyNameRes.success, false, "Nama string kosong harus ditolak");
    assert.match(emptyNameRes.error ?? "", /Nama wajib diisi/);

    const whitespaceNameRes = await updateMyProfile({ name: "     " });
    assert.equal(whitespaceNameRes.success, false, "Nama hanya whitespace harus ditolak");
    assert.match(whitespaceNameRes.error ?? "", /Nama wajib diisi/);

    // ==============================================================================
    // 4. Nama melebihi batas panjang (191 karakter) harus ditolak
    // ==============================================================================
    const tooLongNameRes = await updateMyProfile({ name: "A".repeat(192) });
    assert.equal(tooLongNameRes.success, false, "Nama > 191 karakter harus ditolak");
    assert.match(tooLongNameRes.error ?? "", /Nama maksimal 191 karakter/);

    // ==============================================================================
    // 5. Admin mengubah nama sendiri: berhasil, ID diambil dari sesi
    // ==============================================================================
    setSession({
      id: "adm-1",
      name: "Admin Sutrisno",
      email: "admin.sutrisno@pertanian.go.id",
      role: "ADMIN",
      mustChangePassword: false,
      isActive: true,
    });
    capturedArgs = null;
    const adminRes = await updateMyProfile({ name: "  Dr. Ir. Sutrisno, M.Si  " });
    assert.equal(adminRes.success, true, "Admin ubah nama sendiri harus berhasil");
    if (adminRes.success) {
      assert.equal(adminRes.user.name, "Dr. Ir. Sutrisno, M.Si", "Nama harus di-trim");
      assert.equal(adminRes.user.id, "adm-1", "ID harus milik admin yang login");
    }
    assert.equal(capturedArgs.where.id, "adm-1", "where.id harus dari session admin");
    assert.equal(capturedArgs.data.name, "Dr. Ir. Sutrisno, M.Si");
    assert.equal(capturedArgs.data.role, undefined, "Role tidak boleh diubah");
    assert.equal(capturedArgs.data.email, undefined, "Email tidak boleh diubah");
    assert.equal(capturedArgs.data.nip, undefined, "NIP tidak boleh diubah");

    // ==============================================================================
    // 6. PJ (role USER) mengubah nama sendiri: berhasil
    // ==============================================================================
    setSession({
      id: "pj-2",
      name: "Siti Rahma",
      email: "siti.rahma@pertanian.go.id",
      role: "USER",
      mustChangePassword: false,
      isActive: true,
    });
    capturedArgs = null;
    const pjRes = await updateMyProfile({ name: "Siti Rahmawati, S.P." });
    assert.equal(pjRes.success, true, "PJ ubah nama sendiri harus berhasil");
    if (pjRes.success) {
      assert.equal(pjRes.user.name, "Siti Rahmawati, S.P.");
      assert.equal(pjRes.user.id, "pj-2");
    }
    assert.equal(capturedArgs.where.id, "pj-2", "where.id harus dari session PJ");
    assert.equal(capturedArgs.data.name, "Siti Rahmawati, S.P.");

    // ==============================================================================
    // 7. Pengguna tidak dapat memanipulasi userId orang lain via client payload
    // ==============================================================================
    capturedArgs = null;
    const spoofAttempt = await updateMyProfile({
      name: "Nama Hacked",
      userId: "target-user-lain",
    } as any);
    assert.equal(spoofAttempt.success, true);
    assert.equal(
      capturedArgs.where.id,
      "pj-2",
      "where.id HARUS tetap menggunakan id sesi pemanggil ('pj-2'), bukan 'target-user-lain'",
    );
    if (spoofAttempt.success) {
      assert.equal(spoofAttempt.user.id, "pj-2");
    }

    // ==============================================================================
    // 8. Penanganan error database: pesan aman tanpa bocor informasi internal
    // ==============================================================================
    (prisma.user as any).update = async () => {
      throw new Error("P2010: Raw query failed: Connection refused to 127.0.0.1:3306");
    };
    const dbErrorRes = await updateMyProfile({ name: "Nama Valid" });
    assert.equal(dbErrorRes.success, false, "DB error harus menghasilkan success: false");
    assert.equal(
      dbErrorRes.error,
      "Gagal memperbarui profil. Silakan coba lagi.",
      "Pesan error tidak boleh membocorkan detail koneksi database",
    );

    console.log("src/features/update-my-profile.test.ts passed: semua skenario update profil terverifikasi.");
  } finally {
    // Pulihkan mock
    (prisma.user as any).update = originalUpdate;
    __setMockSessionForTest(null);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
