package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

import java.util.ArrayList;
import java.util.List;

public class HymnNumberTest {
    private static List<JSONObject> hymns(int... numbers) throws Exception {
        List<JSONObject> rows = new ArrayList<>();
        for (int n : numbers) rows.add(new JSONObject().put("id", "p:singalong:hymn/" + n).put("number", n));
        return rows;
    }

    @Test public void theTypedNumberIsTheRowWithThatHymnNumber() throws Exception {
        List<JSONObject> rows = hymns(1, 2, 5, 85, 301);
        assertEquals(2, HymnNumber.indexOf(rows, "5"));
        assertEquals(4, HymnNumber.indexOf(rows, " 301 "));
        assertEquals("a leading zero is the same hymn", 3, HymnNumber.indexOf(rows, "085"));
    }

    @Test public void nothingTypedNotANumberOrNoSuchHymnIsNoRow() throws Exception {
        List<JSONObject> rows = hymns(1, 2, 5);
        assertEquals(-1, HymnNumber.indexOf(rows, ""));
        assertEquals(-1, HymnNumber.indexOf(rows, null));
        assertEquals(-1, HymnNumber.indexOf(rows, "abc"));
        assertEquals(-1, HymnNumber.indexOf(rows, "0"));
        assertEquals(-1, HymnNumber.indexOf(rows, "6"));
        assertEquals(-1, HymnNumber.indexOf(rows, "999999999999"));
    }
}
