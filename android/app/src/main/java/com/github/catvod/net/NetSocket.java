package com.github.catvod.net;

/** 兼容占位：TVBox 的 NetSocket 接口，少量爬虫只做引用。 */
public class NetSocket {

    public interface Event {
        void onOpen();

        void onMessage(String msg);

        void onClosed();

        void onFailure(Throwable t);
    }

    public interface Listener {
        void onOpen(Event event);
    }

    public boolean send(byte[] bytes) {
        return false;
    }

    public boolean send(String text) {
        return false;
    }

    public void close() {
    }
}