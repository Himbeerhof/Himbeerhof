package com.himbeerhof.scanarepdf;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;

/** Dă camerei și aplicațiilor de trimitere acces la fișierele din cache (poze, PDF-uri). */
public class FilesProvider extends ContentProvider {
    public static final String AUTH = "com.himbeerhof.scanarepdf.files";

    public static Uri uriFor(File cacheDir, File f) {
        String rel = f.getAbsolutePath().substring(cacheDir.getAbsolutePath().length());
        return Uri.parse("content://" + AUTH + rel);
    }

    private File fileFor(Uri uri) throws FileNotFoundException {
        try {
            File root = getContext().getCacheDir().getCanonicalFile();
            File f = new File(root, uri.getPath()).getCanonicalFile();
            if (!f.getPath().startsWith(root.getPath() + File.separator)) throw new FileNotFoundException();
            return f;
        } catch (IOException e) { throw new FileNotFoundException(e.getMessage()); }
    }

    @Override public boolean onCreate() { return true; }

    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        File f = fileFor(uri);
        if (!mode.equals("r")) f.getParentFile().mkdirs();
        return ParcelFileDescriptor.open(f, ParcelFileDescriptor.parseMode(mode));
    }

    @Override public String getType(Uri uri) {
        String p = uri.getPath();
        if (p.endsWith(".pdf")) return "application/pdf";
        if (p.endsWith(".jpg")) return "image/jpeg";
        return "application/octet-stream";
    }

    @Override public Cursor query(Uri uri, String[] proj, String sel, String[] args, String sort) {
        File f;
        try { f = fileFor(uri); } catch (FileNotFoundException e) { return null; }
        MatrixCursor c = new MatrixCursor(new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE});
        c.addRow(new Object[]{f.getName(), f.length()});
        return c;
    }

    @Override public Uri insert(Uri uri, ContentValues v) { return null; }
    @Override public int delete(Uri uri, String s, String[] a) { return 0; }
    @Override public int update(Uri uri, ContentValues v, String s, String[] a) { return 0; }
}
