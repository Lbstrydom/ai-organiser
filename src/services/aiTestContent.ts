/**
 * What the check of an AI job sends: fixed, public and the same for everybody. Nothing of the person is ever added to it.
 * An answer proves the job only when it holds the word, so each word is in the content and never in the question.
 */

/** Black letters on white, 320 x 120, 8-bit grey. */
export const TEST_PICTURE = {
    word: 'lemon',
    mediaType: 'image/png',
    base64: [
    'iVBORw0KGgoAAAANSUhEUgAAAUAAAAB4CAAAAACmpXQCAAAC/ElEQVR42u3bW3arMAxGYU/yn6QmSR/OyQVbkl1CuoKy9daQCPwVfKdtxEvRIAAQQAABJAAEEEAACQABBBBAAkAAAQSQABBAAAEkAA',
    'QQQAAJAAEEEEACQACjMKn9C8k+HNDa7VLTr90KFIf1Cf2scn/kXlH6rS07ulamSwC2sNxB4ZUmdxPVBrT09rLp3RcSJnd5KUCleWz9LIpvZQNw5SQKAVUZcG+UHpydQ2FlagAunUJha2SFAZWlscj2',
    'f/fP4l7PyuP9iYC2nNDrZSRtawRlC9/vL6sWoC0dU9wm+IeSf9M3AlrWrZOXbKV+vDighsS3T8ZsygYWT0e1UhtUAbRB5HZgzLY8PA4BVQ5QFj2nI6C1/DLUEvK4gbk44NZnvt+SQzblMy8e8NiRqg',
    'fYV4LqDjiAmvZDY0CVAzS/zDZma7OrsBb9xGuiqwFaVwUO2azN0ieAyeN9oaGcuQn3qXW/IX8PuMWATgVaBlAeoDLAbQqoAcmGyygDuH+GH3/0gJoDKgYc+9k1AW0BUIcAh254GcBdJfioAk8H7Ecq',
    'dQCf0J4rxLMB+4e4HqA9Pn8LYNeO1AG0EdC2Q41ISwG7sV6VjvSuEnSe5pO6MeNouhDgg82tss4YiTgzXgUBzd4MuGtHCgGaOzkYA85nY8LhWhtmcisA3p9cZYDpTqHJdJbCBZcagPKKdOaEqpKewv',
    'cAvjClr3jNrwSgu5/tzEUlJaumZQEtW9ZMN1Pm0/YqCLh5Cz+WLay3bBhkKaBVBJRTIku3diTbLjVZeVMlQHPuCgsB7ejmonjX4B8D5nvy5tvb2muAh7e3KSlOCcBt5Tvb8Q2W2R7iGoBOFWYnbvFV',
    'Up4agJbsYj1hk7mSAn0b4KHXHLJ3oWoAOjMFduKLNkpKVARQ8cTJ6qteikcn2YbWbwT89cuGWpj+fyfgR8aVXnclAAQQQAAJAAEEEEACQAABBBBAAkAAAQSQABBAAAEkAAQQQAAJAAEEEEACQAABBJ',
    'AAEEAAASQABBDAgvEDIPYKtuVVRRIAAAAASUVORK5CYII=',
    ].join(''),
} as const;

/** One page, one word, a standard font. */
export const TEST_PDF = {
    word: 'violin',
    mediaType: 'application/pdf',
    base64: [
    'JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2',
    'JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCA1OTUgODQyXSAvQ29udGVudHMgNCAwIFIgL1Jlc291cmNlcyA8PCAvRm9udCA8PCAvRjEgNSAwIFIg',
    'Pj4gPj4gPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCAzNyA+PgpzdHJlYW0KQlQgL0YxIDQ4IFRmIDcyIDcwMCBUZCAoVklPTElOKSBUaiBFVAplbmRzdHJlYW0KZW5kb2JqCjUgMCBvYmoKPD',
    'wgL1R5cGUgL0ZvbnQgL1N1YnR5cGUgL1R5cGUxIC9CYXNlRm9udCAvSGVsdmV0aWNhID4+CmVuZG9iagp4cmVmCjAgNgowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMDkgMDAwMDAgbiAKMDAw',
    'MDAwMDA1OCAwMDAwMCBuIAowMDAwMDAwMTE1IDAwMDAwIG4gCjAwMDAwMDAyNDEgMDAwMDAgbiAKMDAwMDAwMDMyOCAwMDAwMCBuIAp0cmFpbGVyCjw8IC9TaXplIDYgL1Jvb3QgMSAwIFIgPj4Kc3',
    'RhcnR4cmVmCjM5OAolJUVPRgo=',
    ].join(''),
} as const;

export const QUESTION_PICTURE = 'Which word is written in this picture? Answer with that one word only.';
export const QUESTION_PDF = 'Which word is written in this PDF? Answer with that one word only.';

/** The first video that was ever put on YouTube, 19 seconds long. */
export const TEST_VIDEO = {
    url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
    word: 'elephant',
    question: 'Which animals does the person in this video talk about? Answer with one word only.',
} as const;

/** One small public site made for examples: one result, and hardly any text to read. */
export const TEST_SEARCH = {
    site: 'example.com',
    system: 'Use the web search tool exactly once, then answer with one word.',
    question: 'Search the web once for "example domain". Then answer with the word done only.',
    words: 'example domain',
} as const;

export const holds = (answer: string | undefined, word: string): boolean => (answer ?? '').toLowerCase().includes(word);
